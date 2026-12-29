"""Shape check for Panel.content (specs/panel_design.md): a dashboard's JSON
document must have `parameters`/`datastores` arrays and a single `layout`
root under `content`. Shared by panels.views.upload() (file/JSON import) and
PanelSerializer.validate_content() (every other create/update, including the
MCP server's write tools), so any route that can set `content` enforces the
same guard rather than trusting the caller -- the Editor's own UI always
produces a valid shape, but an uploaded file or AI-authored JSON might not.
"""
from __future__ import annotations

INVALID_SHAPE_MESSAGE = (
    "Not a valid dashboard content: expected parameters/datastores arrays and a single 'layout' root."
)


def validate_panel_content_shape(content) -> str | None:
    """Returns an error message if `content` doesn't match the expected
    shape, or None if it does."""
    content_list = content.get('content') if isinstance(content, dict) else None
    is_valid = (
        isinstance(content, dict)
        and isinstance(content.get('parameters'), list)
        and isinstance(content.get('datastores'), list)
        and isinstance(content_list, list)
        and len(content_list) == 1
        and isinstance(content_list[0], dict)
        and content_list[0].get('type') == 'layout'
    )
    return None if is_valid else INVALID_SHAPE_MESSAGE
