import json

from django.contrib.auth import get_user_model
from django.test import TestCase

from apikeys.models import ApiKey

from .models import Panel

User = get_user_model()

VALID_CONTENT = {
    'parameters': [],
    'datastores': [],
    'content': [{'id': 'root', 'type': 'layout', 'direction': 'vertical', 'weight': 1, 'components': []}],
}


def _make_api_key(user) -> str:
    secret, key_hash = ApiKey.generate()
    ApiKey.objects.create(id=f'key-{user.username}', name=user.username, user=user, key_prefix=secret[:11], key_hash=key_hash)
    return secret


class PanelApiKeyAuthTests(TestCase):
    """specs/mcp_interface.md: a personal API key (apikeys.ApiKey) must be
    able to drive the same Panel endpoints a logged-in session can, subject
    to the exact same IsAdminOrReadOnly permission."""

    def setUp(self):
        self.admin = User.objects.create_user('admin', is_superuser=True)
        self.viewer = User.objects.create_user('viewer')
        self.admin_key = _make_api_key(self.admin)
        self.viewer_key = _make_api_key(self.viewer)

    def test_api_key_can_list_panels(self):
        Panel.objects.create(id='p1', name='P1', content=VALID_CONTENT)
        response = self.client.get('/api/panels/', headers={'X-Api-Key': self.viewer_key})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.json()), 1)

    def test_admin_api_key_can_create_panel(self):
        body = {'id': 'new-panel', 'name': 'New Panel', 'content': VALID_CONTENT}
        response = self.client.post(
            '/api/panels/', data=json.dumps(body), content_type='application/json', headers={'X-Api-Key': self.admin_key}
        )
        self.assertEqual(response.status_code, 201, response.content)
        self.assertTrue(Panel.objects.filter(id='new-panel').exists())

    def test_non_admin_api_key_cannot_create_panel(self):
        body = {'id': 'new-panel', 'name': 'New Panel', 'content': VALID_CONTENT}
        response = self.client.post(
            '/api/panels/', data=json.dumps(body), content_type='application/json', headers={'X-Api-Key': self.viewer_key}
        )
        self.assertEqual(response.status_code, 403)
        self.assertFalse(Panel.objects.filter(id='new-panel').exists())

    def test_invalid_api_key_is_rejected(self):
        # ApiKeyAuthentication.authenticate() raises AuthenticationFailed; DRF
        # maps that to 403 here since no authenticator on this viewset sets a
        # WWW-Authenticate challenge (same as the existing pull/push API).
        response = self.client.get('/api/panels/', headers={'X-Api-Key': 'bb_not-a-real-key'})
        self.assertEqual(response.status_code, 403)


class PanelContentShapeValidationTests(TestCase):
    """PanelSerializer.validate_content (panels/validation.py): every
    create/update now enforces the same shape upload() already checked, so
    AI- or script-authored content can't silently save something the
    Editor/renderer can't handle."""

    def setUp(self):
        self.admin = User.objects.create_user('admin', is_superuser=True)
        self.client.force_login(self.admin)

    def test_create_with_valid_content_succeeds(self):
        body = {'id': 'ok-panel', 'name': 'OK', 'content': VALID_CONTENT}
        response = self.client.post('/api/panels/', data=json.dumps(body), content_type='application/json')
        self.assertEqual(response.status_code, 201, response.content)

    def test_create_with_missing_layout_root_is_rejected(self):
        bad_content = {'parameters': [], 'datastores': [], 'content': []}
        body = {'id': 'bad-panel', 'name': 'Bad', 'content': bad_content}
        response = self.client.post('/api/panels/', data=json.dumps(body), content_type='application/json')
        self.assertEqual(response.status_code, 400)
        self.assertIn('content', response.json())
        self.assertFalse(Panel.objects.filter(id='bad-panel').exists())

    def test_update_without_touching_content_is_unaffected(self):
        panel = Panel.objects.create(id='existing', name='Existing', content=VALID_CONTENT)
        response = self.client.patch(
            f'/api/panels/{panel.id}/', data=json.dumps({'description': 'updated'}), content_type='application/json'
        )
        self.assertEqual(response.status_code, 200, response.content)
        panel.refresh_from_db()
        self.assertEqual(panel.description, 'updated')
