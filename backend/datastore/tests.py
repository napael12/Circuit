from django.test import SimpleTestCase

from .models import Datastore
from .postprocessor import PostprocessorError, apply, apply_ops, validate_ops
from .serializers import DatastoreSerializer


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
