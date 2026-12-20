"""ensure unique push subscription endpoint

Revision ID: 2026_12_20_0100_unique_push_subscription_endpoint
Revises: 2026_12_20_0000_add_auto_search_subscriptions
Create Date: 2026-12-20 01:00:00.000000

"""
from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = '2026_12_20_0100_unique_push_subscription_endpoint'
down_revision: Union[str, Sequence[str], None] = '2026_12_20_0000_add_auto_search_subscriptions'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
	# Endpoint браузера принадлежит только одному аккаунту. Оставляем самую
	# новую подписку (наибольший id) для каждого endpoint, чтобы дубли от
	# прежних гонок не мешали глобальному уникальному ключу.
	op.execute(
		"""
		DELETE FROM push_subscriptions AS old
		USING push_subscriptions AS newer
		WHERE old.endpoint = newer.endpoint
			AND old.id < newer.id
		"""
	)
	op.create_unique_constraint(
		op.f('uq_push_subscriptions_endpoint'),
		'push_subscriptions',
		['endpoint'],
	)


def downgrade() -> None:
	op.drop_constraint(
		op.f('uq_push_subscriptions_endpoint'),
		'push_subscriptions',
		type_='unique',
	)
