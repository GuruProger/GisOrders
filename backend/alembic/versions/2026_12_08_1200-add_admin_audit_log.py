"""add admin audit log table

Revision ID: 2026_12_08_1200_add_admin_audit_log
Revises: 2026_12_06_0100_rename_push_subscription_table
Create Date: 2026-12-08 12:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = '2026_12_08_1200_add_admin_audit_log'
down_revision: Union[str, Sequence[str], None] = '2026_12_06_0100_rename_push_subscription_table'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
	op.create_table(
		'admin_audit_log',
		sa.Column('id', sa.Integer(), nullable=False),
		sa.Column('actor_id', sa.Integer(), nullable=True),
		sa.Column('actor_username', sa.String(length=150), nullable=False),
		sa.Column('action', sa.String(length=64), nullable=False),
		sa.Column('target_type', sa.String(length=32), nullable=False),
		sa.Column('target_id', sa.Integer(), nullable=True),
		sa.Column('target_label', sa.String(length=255), nullable=True),
		sa.Column('changes', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
		sa.Column('request_id', sa.String(length=128), nullable=True),
		sa.Column('created_at', sa.DateTime(timezone=True), nullable=False),
		sa.ForeignKeyConstraint(
			['actor_id'],
			['user.id'],
			name='fk_admin_audit_log_actor_id_user',
			ondelete='SET NULL',
		),
		sa.PrimaryKeyConstraint('id', name='pk_admin_audit_log'),
	)

	op.create_index(
		op.f('ix_admin_audit_log_actor_id'),
		'admin_audit_log',
		['actor_id'],
		unique=False,
	)
	op.create_index(
		op.f('ix_admin_audit_log_action'),
		'admin_audit_log',
		['action'],
		unique=False,
	)
	op.create_index(
		op.f('ix_admin_audit_log_target_type'),
		'admin_audit_log',
		['target_type'],
		unique=False,
	)
	op.create_index(
		op.f('ix_admin_audit_log_target_id'),
		'admin_audit_log',
		['target_id'],
		unique=False,
	)
	op.create_index(
		op.f('ix_admin_audit_log_request_id'),
		'admin_audit_log',
		['request_id'],
		unique=False,
	)
	op.create_index(
		op.f('ix_admin_audit_log_created_at'),
		'admin_audit_log',
		['created_at'],
		unique=False,
	)
	op.create_index(
		op.f('ix_admin_audit_log_actor_id_created_at'),
		'admin_audit_log',
		['actor_id', 'created_at'],
		unique=False,
	)
	op.create_index(
		op.f('ix_admin_audit_log_target_type_target_id'),
		'admin_audit_log',
		['target_type', 'target_id'],
		unique=False,
	)
	op.create_index(
		op.f('ix_admin_audit_log_action_created_at'),
		'admin_audit_log',
		['action', 'created_at'],
		unique=False,
	)


def downgrade() -> None:
	op.drop_index(op.f('ix_admin_audit_log_action_created_at'), table_name='admin_audit_log')
	op.drop_index(op.f('ix_admin_audit_log_target_type_target_id'), table_name='admin_audit_log')
	op.drop_index(op.f('ix_admin_audit_log_actor_id_created_at'), table_name='admin_audit_log')
	op.drop_index(op.f('ix_admin_audit_log_created_at'), table_name='admin_audit_log')
	op.drop_index(op.f('ix_admin_audit_log_request_id'), table_name='admin_audit_log')
	op.drop_index(op.f('ix_admin_audit_log_target_id'), table_name='admin_audit_log')
	op.drop_index(op.f('ix_admin_audit_log_target_type'), table_name='admin_audit_log')
	op.drop_index(op.f('ix_admin_audit_log_action'), table_name='admin_audit_log')
	op.drop_index(op.f('ix_admin_audit_log_actor_id'), table_name='admin_audit_log')
	op.drop_table('admin_audit_log')
