# Fixes a bug in 0003_sample_connections: it seeded 'sample-rest' and
# 'sample-file' with type values ('rest', 'file') that predate the current
# TYPE_CHOICES (sql, snowflake, s3, http) -- any value outside those choices
# crashes the Manager > Connections grid (it indexes an icon/label map by
# `type`, and an unmatched key renders `undefined` as a component, which
# React refuses: "Element type is invalid"). 0003 itself is fixed for brand
# new installs; this repairs a database where it already ran.
from django.db import migrations


def fix_samples(apps, schema_editor):
    DataConnection = apps.get_model('connections', 'DataConnection')
    # Only touch rows still carrying the legacy type -- never a same-id row
    # someone has since repurposed with a real, valid type of their own.
    DataConnection.objects.filter(id='sample-rest', type='rest').update(type='http', config={'auth_type': 'none'})
    DataConnection.objects.filter(id='sample-file', type='file').delete()


class Migration(migrations.Migration):

    dependencies = [
        ('connections', '0009_alter_dataconnection_type'),
    ]

    operations = [
        migrations.RunPython(fix_samples, migrations.RunPython.noop),
    ]
