"""Add two-sided order completion: executor_confirmed_at, cancellation_reason, COMPLETED status

Revision ID: 2026_12_05_1200_add_two_sided_order_completion
Revises: 2026_12_04_1300_add_push_subscriptions
Create Date: 2026-12-05 12:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = '2026_12_05_1200_add_two_sided_order_completion'
down_revision: Union[str, Sequence[str], None] = '2026_12_04_1300_add_push_subscriptions'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
	# Добавляем новое значение статуса COMPLETED в enum order_status
	op.execute(
		"ALTER TYPE order_status ADD VALUE 'COMPLETED' AFTER 'ASSIGNED'"
	)

	# Поле: время подтверждения завершения исполнителем
	op.add_column(
		'order',
		sa.Column(
			'executor_confirmed_at',
			sa.DateTime(timezone=True),
			nullable=True,
		),
	)

	# Поле: причина отмены/закрытия заказа
	op.add_column(
		'order',
		sa.Column(
			'cancellation_reason',
			sa.Text(),
			nullable=True,
		),
	)


def downgrade() -> None:
	op.drop_column('order', 'cancellation_reason')
	op.drop_column('order', 'executor_confirmed_at')
	# Удаление значения из enum не поддерживается PostgreSQL напрямую,
	# оставим как есть (старый код не будет использовать COMPLETED)
