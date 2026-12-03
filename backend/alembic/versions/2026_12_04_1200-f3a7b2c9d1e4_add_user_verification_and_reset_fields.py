"""add user.is_verified and password reset / email verification tokens

Revision ID: f3a7b2c9d1e4
Revises: a7c1f0b2d4e6
Create Date: 2026-12-04 12:00:00.000000

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

# revision identifiers, used by Alembic.
revision: str = 'f3a7b2c9d1e4'
down_revision: Union[str, Sequence[str], None] = 'a7c1f0b2d4e6'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
	op.add_column(
		'user',
		sa.Column(
			'is_verified',
			sa.Boolean(),
			nullable=False,
			server_default=sa.false(),
		),
	)
	op.add_column(
		'user',
		sa.Column('email_verification_token', sa.String(), nullable=True),
	)
	op.add_column(
		'user',
		sa.Column(
			'email_verification_expires',
			sa.DateTime(timezone=True),
			nullable=True,
		),
	)
	op.add_column(
		'user',
		sa.Column('password_reset_token', sa.String(), nullable=True),
	)
	op.add_column(
		'user',
		sa.Column(
			'password_reset_expires',
			sa.DateTime(timezone=True),
			nullable=True,
		),
	)
	op.create_index(
		'ix_user_email_verification_token',
		'user',
		['email_verification_token'],
		unique=True,
	)
	op.create_index(
		'ix_user_password_reset_token',
		'user',
		['password_reset_token'],
		unique=True,
	)


def downgrade() -> None:
	op.drop_index('ix_user_password_reset_token', table_name='user')
	op.drop_index('ix_user_email_verification_token', table_name='user')
	op.drop_column('user', 'password_reset_expires')
	op.drop_column('user', 'password_reset_token')
	op.drop_column('user', 'email_verification_expires')
	op.drop_column('user', 'email_verification_token')
	op.drop_column('user', 'is_verified')
