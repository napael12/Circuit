import json

from django.contrib.auth import get_user_model
from django.test import SimpleTestCase, TestCase

from apikeys.models import ApiKey

from .models import Datastore
from .postprocessor import PostprocessorError, apply, apply_ops, validate_ops
from .serializers import DatastoreSerializer

User = get_user_model()


class ApplyOpsTests(SimpleTestCase):
    """Happy-path coverage for each op in datastore.postprocessor._OPS."""

    def setUp(self):
        self.rows = [
            {'region': 'west', 'revenue': 100, 'cost': 40},
            {'region': 'west', 'revenue': 50, 'cost': 10},
            {'region': 'east', 'revenue': 200, 'cost': 150},
        ]

    def test_assign_adds_computed_column(self):
        df = apply_ops(self._df(), [{'type': 'assign', 'column': 'profit', 'expr': 'revenue - cost'}])
        self.assertEqual(list(df['profit']), [60, 40, 50])

    def test_rename(self):
        df = apply_ops(self._df(), [{'type': 'rename', 'mapping': {'revenue': 'rev'}}])
        self.assertIn('rev', df.columns)
        self.assertNotIn('revenue', df.columns)

    def test_drop(self):
        df = apply_ops(self._df(), [{'type': 'drop', 'columns': ['cost']}])
        self.assertNotIn('cost', df.columns)

    def test_filter(self):
        df = apply_ops(self._df(), [{'type': 'filter', 'expr': 'revenue > 60'}])
        self.assertEqual(len(df), 2)

    def test_groupby_aggregates(self):
        df = apply_ops(self._df(), [{'type': 'groupby', 'by': ['region'], 'agg': {'revenue': 'sum'}}])
        rows = {row['region']: row['revenue'] for _, row in df.iterrows()}
        self.assertEqual(rows, {'west': 150, 'east': 200})

    def test_sort(self):
        df = apply_ops(self._df(), [{'type': 'sort', 'by': ['revenue'], 'ascending': False}])
        self.assertEqual(list(df['revenue']), [200, 100, 50])

    def test_hierarchy_nests_groups_and_keeps_leaves(self):
        rows = [
            {'global_region': 'Americas', 'region': 'North', 'revenue': 100},
            {'global_region': 'Americas', 'region': 'South', 'revenue': 50},
            {'global_region': 'EMEA', 'region': 'Europe', 'revenue': 200},
        ]
        import pandas as pd
        df = apply_ops(pd.DataFrame(rows), [
            {'type': 'hierarchy', 'by': ['global_region', 'region'], 'agg': {'revenue': 'sum'}},
        ])
        by_id = {row['id']: row for _, row in df.iterrows()}

        # one top-level row per global_region, parentless, summed across both its regions
        americas = next(r for r in by_id.values() if r.get('global_region') == 'Americas' and pd.isna(r.get('region')))
        # apply_ops alone doesn't run apply()'s NaN->None JSON-safety pass, so a
        # missing/None value surfaces as NaN here -- pd.isna covers both.
        self.assertTrue(pd.isna(americas['parentId']))
        self.assertEqual(americas['revenue'], 150)
        self.assertEqual(americas['nodeLabel'], 'Americas')

        # one second-level row per (global_region, region), parented to its global_region row
        north = next(r for r in by_id.values() if r.get('region') == 'North')
        self.assertEqual(north['parentId'], americas['id'])
        self.assertEqual(north['revenue'], 100)
        self.assertEqual(north['nodeLabel'], 'North')

        # the original rows survive untouched as leaves, parented to their region row
        leaves = [r for r in by_id.values() if r['id'].startswith('leaf::')]
        self.assertEqual(len(leaves), 3)
        leaf = next(r for r in leaves if r['region'] == 'North')
        self.assertEqual(leaf['parentId'], north['id'])
        self.assertEqual(leaf['revenue'], 100)
        # a leaf's nodeLabel is also just the deepest `by` column -- its own
        # Region, same convention as its parent Region row's nodeLabel.
        self.assertEqual(leaf['nodeLabel'], 'North')

    def test_hierarchy_without_agg_just_nests(self):
        rows = [{'a': 'x', 'b': 'p'}, {'a': 'x', 'b': 'q'}]
        import pandas as pd
        df = apply_ops(pd.DataFrame(rows), [{'type': 'hierarchy', 'by': ['a', 'b'], 'agg': {}}])
        # 1 distinct "a" row + 2 distinct ("a", "b") rows + 2 original leaves
        self.assertEqual(len(df), 5)

    def test_hierarchy_merge_single_leaf_folds_redundant_child_into_group_row(self):
        rows = [
            # USA has two rows (e.g. two years of data) -- its country-level
            # group row stays separate, with both leaves nested under it.
            {'global_region': 'Americas', 'region': 'North', 'country': 'USA', 'code': 'US', 'year': 2020},
            {'global_region': 'Americas', 'region': 'North', 'country': 'USA', 'code': 'US', 'year': 2021},
            # Canada has exactly one row -- its group row and leaf fold into one.
            {'global_region': 'Americas', 'region': 'North', 'country': 'Canada', 'code': 'CA', 'year': 2020},
        ]
        import pandas as pd
        df = apply_ops(pd.DataFrame(rows), [
            {'type': 'hierarchy', 'by': ['global_region', 'region', 'country'], 'agg': {}, 'mergeSingleLeaf': True},
        ])
        by_id = {row['id']: row for _, row in df.iterrows()}

        # Canada's country-level group row absorbed its only leaf's own columns...
        canada = next(r for r in by_id.values() if r.get('country') == 'Canada')
        self.assertEqual(canada['id'], 'h2::Americas::North::Canada')
        self.assertEqual(canada['code'], 'CA')
        self.assertEqual(canada['year'], 2020)
        self.assertEqual(canada['nodeLabel'], 'Canada')
        # ...and no separate leaf row remains for it.
        self.assertFalse(any(r['id'].startswith('leaf::') and r.get('country') == 'Canada' for r in by_id.values()))

        # USA has two distinct rows -- its group row (blank `code`/`year`)
        # and both leaves (with `code`/`year`) are all still present.
        usa = next(r for r in by_id.values() if r['id'] == 'h2::Americas::North::USA')
        self.assertTrue(pd.isna(usa['code']))
        leaves_under_usa = [r for r in by_id.values() if r['id'].startswith('leaf::') and r.get('parentId') == usa['id']]
        self.assertEqual(len(leaves_under_usa), 2)
        self.assertEqual({r['year'] for r in leaves_under_usa}, {2020, 2021})

    def test_hierarchy_omits_nan_group_rows(self):
        # A row missing 'b' would otherwise mint a "h1::x::nan" group node --
        # neither branch (agg or no-agg) should produce one.
        import pandas as pd
        rows = [{'a': 'x', 'b': 'p'}, {'a': 'x', 'b': None}]

        no_agg = apply_ops(pd.DataFrame(rows), [{'type': 'hierarchy', 'by': ['a', 'b'], 'agg': {}}])
        self.assertFalse(any('nan' in str(i) for i in no_agg['id']))

        with_agg = apply_ops(pd.DataFrame(rows), [{'type': 'hierarchy', 'by': ['a', 'b'], 'agg': {'a': 'count'}}])
        self.assertFalse(any('nan' in str(i) for i in with_agg['id']))

    def test_unknown_agg_function_is_rejected_for_hierarchy(self):
        import pandas as pd
        with self.assertRaises(PostprocessorError):
            apply_ops(pd.DataFrame([{'a': 1}]), [{'type': 'hierarchy', 'by': ['a'], 'agg': {'a': 'eval'}}])

    def test_assign_multiplies_two_columns(self):
        # Regression: simpleeval's safe_mult/safe_power wrap the plain
        # operator with a length/magnitude DoS check (e.g. `b * len(a) >
        # MAX_STRING_LENGTH`) that, against two pandas Series, produces
        # another Series -- and the `if` around it then raises "truth value
        # of a Series is ambiguous". Caught via the `run` skill driving the
        # real UI against the `movies` datastore with "vote_average * popularity".
        df = apply_ops(self._df(), [{'type': 'assign', 'column': 'impact', 'expr': 'revenue * cost'}])
        self.assertEqual(list(df['impact']), [4000, 500, 30000])

    def test_assign_raises_column_to_a_power(self):
        df = apply_ops(self._df(), [{'type': 'assign', 'column': 'sq', 'expr': 'cost ** 2'}])
        self.assertEqual(list(df['sq']), [1600, 100, 22500])

    def test_pipeline_chains_steps_in_order(self):
        df = apply_ops(self._df(), [
            {'type': 'assign', 'column': 'profit', 'expr': 'revenue - cost'},
            {'type': 'groupby', 'by': ['region'], 'agg': {'profit': 'sum'}},
            {'type': 'sort', 'by': ['profit'], 'ascending': False},
        ])
        self.assertEqual(list(df['region']), ['west', 'east'])

    def _df(self):
        import pandas as pd
        return pd.DataFrame(self.rows)


class ApplyEndToEndTests(SimpleTestCase):
    """apply(ds, result) -- the actual services.py entry point, list[dict] in/out."""

    def test_disabled_is_passthrough(self):
        ds = Datastore(postprocessor_enabled=False, postprocessor_ops=[{'type': 'drop', 'columns': ['x']}])
        result = [{'x': 1, 'y': 2}]
        self.assertEqual(apply(ds, result), result)

    def test_empty_ops_is_passthrough(self):
        ds = Datastore(postprocessor_enabled=True, postprocessor_ops=[])
        result = [{'x': 1}]
        self.assertEqual(apply(ds, result), result)

    def test_enabled_applies_pipeline_and_returns_plain_dicts(self):
        ds = Datastore(
            postprocessor_enabled=True,
            postprocessor_ops=[{'type': 'assign', 'column': 'total', 'expr': 'a + b'}],
        )
        result = apply(ds, [{'a': 1, 'b': 2}, {'a': 3, 'b': 4}])
        self.assertEqual(result, [{'a': 1, 'b': 2, 'total': 3}, {'a': 3, 'b': 4, 'total': 7}])

    def test_missing_column_raises_clear_error(self):
        ds = Datastore(postprocessor_enabled=True, postprocessor_ops=[{'type': 'drop', 'columns': ['nope']}])
        with self.assertRaises(PostprocessorError):
            apply(ds, [{'a': 1}])


class SecurityRegressionTests(SimpleTestCase):
    """Pins that simpleeval's defaults reject the standard sandbox-escape
    idioms -- catches a future accidental loosening (e.g. someone adding a
    `functions=`/attribute allowance later) rather than relying on nobody
    ever changing _eval_expr.
    """

    def _assert_blocked(self, expr):
        with self.assertRaises(PostprocessorError):
            apply_ops(self._df(), [{'type': 'assign', 'column': 'x', 'expr': expr}])

    def test_import_is_blocked(self):
        self._assert_blocked("__import__('os').system('echo hi')")

    def test_dunder_attribute_access_is_blocked(self):
        self._assert_blocked("().__class__.__bases__")

    def test_builtins_lookup_is_blocked(self):
        self._assert_blocked("getattr(1, '__class__')")

    def test_unknown_op_type_is_rejected(self):
        with self.assertRaises(PostprocessorError):
            validate_ops([{'type': 'exec', 'code': 'whatever'}])

    def test_too_many_steps_is_rejected(self):
        with self.assertRaises(PostprocessorError):
            validate_ops([{'type': 'sort', 'by': ['a']}] * 26)

    def test_unknown_agg_function_is_rejected(self):
        with self.assertRaises(PostprocessorError):
            apply_ops(self._df(), [{'type': 'groupby', 'by': ['a'], 'agg': {'a': 'eval'}}])

    def _df(self):
        import pandas as pd
        return pd.DataFrame([{'a': 1}])


class SerializerValidationTests(SimpleTestCase):
    """DatastoreSerializer.validate() should reject a broken pipeline at
    Save time, using the same policy as the runtime (postprocessor.validate_ops).
    """

    def test_bad_ops_rejected_at_save(self):
        serializer = DatastoreSerializer()
        with self.assertRaises(Exception) as ctx:
            serializer.validate({
                'source_type': Datastore.SOURCE_SERIALIZED,
                'renderer_type': Datastore.RENDERER_JSON,
                'postprocessor_ops': [{'type': 'not-a-real-op'}],
            })
        self.assertIn('postprocessor_ops', str(ctx.exception))

    def test_valid_ops_pass(self):
        serializer = DatastoreSerializer()
        attrs = {
            'source_type': Datastore.SOURCE_SERIALIZED,
            'renderer_type': Datastore.RENDERER_JSON,
            'postprocessor_ops': [{'type': 'sort', 'by': ['a']}],
        }
        self.assertEqual(serializer.validate(attrs), attrs)


class DatastoreApiKeyAuthTests(TestCase):
    """specs/mcp_interface.md: a personal API key must reach DatastoreViewSet
    the same way a logged-in session does (list, and run the `data` action),
    subject to the same IsAdminOrReadOnly permission on writes."""

    def setUp(self):
        self.viewer = User.objects.create_user('viewer')
        secret, key_hash = ApiKey.generate()
        ApiKey.objects.create(id='key-viewer', name='viewer', user=self.viewer, key_prefix=secret[:11], key_hash=key_hash)
        self.viewer_key = secret
        self.ds = Datastore.objects.create(
            id='embedded-ds',
            source_type=Datastore.SOURCE_SERIALIZED,
            access_type=Datastore.ACCESS_EMBEDDED,
            body=json.dumps([{'region': 'west', 'revenue': 100}]),
            renderer_type=Datastore.RENDERER_JSON,
        )

    def test_api_key_can_list_datastores(self):
        response = self.client.get('/api/datastores/', headers={'X-Api-Key': self.viewer_key})
        self.assertEqual(response.status_code, 200)
        self.assertEqual([d['id'] for d in response.json()], ['embedded-ds'])

    def test_api_key_can_run_data_action(self):
        response = self.client.post(
            f'/api/datastores/{self.ds.id}/data/', data=json.dumps({}), content_type='application/json',
            headers={'X-Api-Key': self.viewer_key},
        )
        self.assertEqual(response.status_code, 200, response.content)
        self.assertEqual(response.json()['data'], [{'region': 'west', 'revenue': 100}])

    def test_api_key_without_admin_cannot_create_datastore(self):
        body = {'id': 'new-ds', 'source_type': Datastore.SOURCE_SERIALIZED}
        response = self.client.post(
            '/api/datastores/', data=json.dumps(body), content_type='application/json',
            headers={'X-Api-Key': self.viewer_key},
        )
        self.assertEqual(response.status_code, 403)
