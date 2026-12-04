"""add push_subscriptions table

Revision ID: 2026_12_04_1300-add_push_subscriptions
Revises: f3a7b2c9d1e4
Create Date: 2026-12-04 13:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = '2026_12_04_1300_add_push_subscriptions'
down_revision: Union[str, Sequence[str], None] = 'f3a7b2c9d1e4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
	op.create_table(
		'push_subscriptions',
		sa.Column('id', sa.Integer(), nullable=False),
		sa.Column('user_id', sa.Integer(), nullable=False),
		sa.Column('endpoint', sa.String(), nullable=False),
		sa.Column('p256dh_key', sa.String(), nullable=False),
		sa.Column('auth_key', sa.String(), nullable=False),
		sa.Column('user_agent', sa.String(), nullable=True),
		sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
		sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
		sa.ForeignKeyConstraint(['user_id'], ['user.id'], ondelete='CASCADE'),
		sa.PrimaryKeyConstraint('id'),
	)
	op.create_index(
		op.f('ix_push_subscriptions_user_id'),
		'push_subscriptions',
		['user_id'],
		unique=False,
	)


def downgrade() -> None:
	op.drop_index(op.f('ix_push_subscriptions_user_id'), table_name='push_subscriptions')
	op.drop_table('push_subscriptions')
