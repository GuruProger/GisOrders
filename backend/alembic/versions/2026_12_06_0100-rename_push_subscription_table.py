"""rename legacy push_subscription table

Revision ID: 2026_12_06_0100_rename_push_subscription_table
Revises: 2026_12_05_1200_add_two_sided_order_completion
Create Date: 2026-12-06 01:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = '2026_12_06_0100_rename_push_subscription_table'
down_revision: Union[str, Sequence[str], None] = '2026_12_05_1200_add_two_sided_order_completion'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Bring databases migrated before the rename in line with the model.

    Fresh databases already get ``push_subscriptions`` from
    ``2026_12_04_1300_add_push_subscriptions``; this only repairs databases
    that were migrated while the table was still named in the singular.
    """
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if not inspector.has_table('push_subscription') or inspector.has_table('push_subscriptions'):
        return

    # Collect names before the rename: the inspector queries the live catalog
    # and would no longer find the old table afterwards.
    index_names = {index['name'] for index in inspector.get_indexes('push_subscription')}
    pk_name = inspector.get_pk_constraint('push_subscription').get('name')

    op.rename_table('push_subscription', 'push_subscriptions')

    if 'ix_push_subscription_user_id' in index_names:
        op.execute(
            'ALTER INDEX ix_push_subscription_user_id '
            'RENAME TO ix_push_subscriptions_user_id'
        )

    if pk_name == 'pk_push_subscription':
        op.execute(
            'ALTER TABLE push_subscriptions '
            'RENAME CONSTRAINT pk_push_subscription TO pk_push_subscriptions'
        )


def downgrade() -> None:
    """Restore the historical singular table name."""
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if not inspector.has_table('push_subscriptions') or inspector.has_table('push_subscription'):
        return

    index_names = {index['name'] for index in inspector.get_indexes('push_subscriptions')}
    pk_name = inspector.get_pk_constraint('push_subscriptions').get('name')

    op.rename_table('push_subscriptions', 'push_subscription')

    if 'ix_push_subscriptions_user_id' in index_names:
        op.execute(
            'ALTER INDEX ix_push_subscriptions_user_id '
            'RENAME TO ix_push_subscription_user_id'
        )

    if pk_name == 'pk_push_subscriptions':
        op.execute(
            'ALTER TABLE push_subscription '
            'RENAME CONSTRAINT pk_push_subscriptions TO pk_push_subscription'
        )
