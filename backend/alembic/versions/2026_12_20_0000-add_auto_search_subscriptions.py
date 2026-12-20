"""add auto_search_subscriptions table

Revision ID: 2026_12_20_0000-add_auto_search_subscriptions
Revises: 94d9bcfcd4b2
Create Date: 2026-12-20 00:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa

from alembic import op

# revision identifiers, used by Alembic.
revision: str = '2026_12_20_0000_add_auto_search_subscriptions'
down_revision: Union[str, Sequence[str], None] = '94d9bcfcd4b2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
	op.create_table(
		'auto_search_subscriptions',
		sa.Column('user_id', sa.Integer(), nullable=False),
		sa.Column('enabled', sa.Boolean(), server_default=sa.text('true'), nullable=False),
		sa.Column('lat', sa.Float(), nullable=False),
		sa.Column('lon', sa.Float(), nullable=False),
		sa.Column('radius_km', sa.Integer(), nullable=False),
		sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
		sa.Column('updated_at', sa.DateTime(timezone=True), nullable=False),
		sa.ForeignKeyConstraint(
			['user_id'], ['user.id'],
			name=op.f('fk_auto_search_subscriptions_user_id_user'),
			ondelete='CASCADE',
		),
		sa.CheckConstraint(
			'lat >= -90 AND lat <= 90',
			name=op.f('ck_auto_search_subscriptions_lat_range'),
		),
		sa.CheckConstraint(
			'lon >= -180 AND lon <= 180',
			name=op.f('ck_auto_search_subscriptions_lon_range'),
		),
		sa.CheckConstraint(
			'radius_km >= 1 AND radius_km <= 50',
			name=op.f('ck_auto_search_subscriptions_radius_km_range'),
		),
		sa.PrimaryKeyConstraint('user_id', name=op.f('pk_auto_search_subscriptions')),
	)


def downgrade() -> None:
	op.drop_table('auto_search_subscriptions')
