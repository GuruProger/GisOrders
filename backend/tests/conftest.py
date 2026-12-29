from datetime import datetime, timedelta, timezone
from typing import AsyncGenerator

import pytest
import pytest_asyncio
from geoalchemy2.elements import WKTElement
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine
from sqlalchemy.pool import NullPool

from api.v1.chat.models import Chat, Message  # noqa: F401
from api.v1.orders.models import Order, OrderProposal, OrderStatus
from api.v1.uploads.models import UploadedImage  # noqa: F401

# Импортируем все модели, чтобы Base.metadata знал о них при create_all
from api.v1.users.models import User
from core.auth import create_access_token, get_password_hash
from core.config import settings
from core.database import Base, db_helper
from core.security import get_current_user
from main import app

_db_url = str(settings.db_url)
TEST_DATABASE_URL = _db_url.rsplit("/", 1)[0] + "/gisorders_test"

# NullPool: каждое соединение создаётся заново, чтобы избежать "грязных" соединений между тестами
engine = create_async_engine(TEST_DATABASE_URL, poolclass=NullPool, echo=False)


@pytest_asyncio.fixture(scope="session")
async def setup_database():
    """Создаёт схему тестовой БД один раз на всю сессию."""
    async with engine.begin() as conn:
        await conn.execute(text("CREATE EXTENSION IF NOT EXISTS postgis;"))
        # drop_all на случай, если осталась старая схема от прошлых прогонов
        await conn.run_sync(Base.metadata.drop_all)
        await conn.run_sync(Base.metadata.create_all)

    yield

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)

    await engine.dispose()


@pytest_asyncio.fixture
async def db(setup_database) -> AsyncGenerator[AsyncSession, None]:
    """
    Каждый тест работает в отдельной транзакции, которая откатывается в конце.
    Так данные не накапливаются между тестами, но FastAPI-эндпоинты видят те же
    объекты, что и сам тест - через переопределённые session_getter'ы.
    """
    connection = await engine.connect()
    transaction = await connection.begin()

    async def _override_session():
        # create_savepoint: commit/rollback запроса работают как SAVEPOINT и не
        # разрушают внешнюю транзакцию теста. Иначе rollback в запросе (например,
        # освобождение соединения на время push-рассылки) откатывал бы фикстуры.
        session = AsyncSession(
            bind=connection,
            expire_on_commit=False,
            join_transaction_mode="create_savepoint",
        )
        try:
            yield session
            # Как session_getter в production: фиксируем изменения запроса.
            await session.commit()
        except Exception:
            await session.rollback()
            raise
        finally:
            await session.close()

    # В проекте сессия берётся двумя способами - переопределяем оба
    app.dependency_overrides[db_helper] = _override_session
    app.dependency_overrides[db_helper.session_getter] = _override_session

    session = AsyncSession(
        bind=connection,
        expire_on_commit=False,
        join_transaction_mode="create_savepoint",
    )

    try:
        yield session
    finally:
        await session.close()
        await transaction.rollback()
        app.dependency_overrides.clear()
        await connection.close()


@pytest_asyncio.fixture
async def client(db: AsyncSession) -> AsyncGenerator[AsyncClient, None]:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac


class CommitOrderProbe:
    """Фиксирует порядок коммитов и отправки ответа клиенту.

    FastAPI выполняет teardown yield-зависимостей (включая коммит в
    ``session_getter``) уже после отправки ответа. Поэтому проверка «commit
    где-то был» проходит и без коммита в самом endpoint, хотя клиент,
    который сразу перезапрашивает данные, получает устаревшее состояние.
    """

    def __init__(self) -> None:
        self.events: list[str] = []
        self.client: AsyncClient | None = None

    @property
    def committed_before_response(self) -> bool:
        """True, только если commit произошёл раньше отправки тела ответа."""
        try:
            commit_at = self.events.index("commit")
            response_at = self.events.index("response_sent")
        except ValueError:
            return False
        return commit_at < response_at


@pytest_asyncio.fixture
async def commit_order(db, monkeypatch) -> AsyncGenerator[CommitOrderProbe, None]:
    """Клиент, который различает commit до ответа и commit в teardown."""
    probe = CommitOrderProbe()
    real_commit = AsyncSession.commit

    async def spy_commit(self, *args, **kwargs):
        probe.events.append("commit")
        return await real_commit(self, *args, **kwargs)

    monkeypatch.setattr(AsyncSession, "commit", spy_commit)

    async def tracked_app(scope, receive, send):
        async def tracked_send(message):
            if message["type"] == "http.response.body" and not message.get("more_body", False):
                probe.events.append("response_sent")
            await send(message)

        await app(scope, receive, tracked_send)

    async with AsyncClient(
        transport=ASGITransport(app=tracked_app), base_url="http://test"
    ) as client:
        probe.client = client
        yield probe


@pytest.fixture(autouse=True)
def reset_rate_limiters():
    """Лимиты живут в памяти процесса - сбрасываем их между тестами."""
    from api.v1.chat.routers import message_limiter
    from api.v1.orders.routers import order_write_limiter
    from api.v1.uploads.routers import upload_limiter
    from api.v1.users.routers import (
        auto_search_limiter,
        forgot_password_limiter,
        login_limiter,
        push_subscribe_limiter,
        refresh_limiter,
        register_limiter,
        reset_password_limiter,
        verify_email_limiter,
    )

    limiters = (
        login_limiter,
        register_limiter,
        forgot_password_limiter,
        push_subscribe_limiter,
        auto_search_limiter,
        refresh_limiter,
        reset_password_limiter,
        verify_email_limiter,
        order_write_limiter,
        message_limiter,
        upload_limiter,
    )
    for limiter in limiters:
        limiter.reset()
    yield
    for limiter in limiters:
        limiter.reset()


@pytest_asyncio.fixture
async def current_user_override(executor: User):
    """
    Мок get_current_user: возвращает executor по умолчанию.
    Через switch_to можно подменить текущего пользователя прямо во время теста.
    """
    _current = executor

    async def _mock() -> User:
        return _current

    app.dependency_overrides[get_current_user] = _mock

    class Switcher:
        def switch_to(self, user: User):
            nonlocal _current
            _current = user

            async def _new_mock() -> User:
                return user

            app.dependency_overrides[get_current_user] = _new_mock

    yield Switcher()


async def make_user(
    db: AsyncSession,
    *,
    email: str,
    username: str,
    password: str = "test1234",
) -> User:
    user = User(
        email=email,
        username=username,
        hashed_password=get_password_hash(password),
    )
    db.add(user)
    # flush вместо commit - чтобы не ломать внешнюю транзакцию теста
    await db.flush()
    await db.refresh(user)
    return user


async def make_order(
    db: AsyncSession,
    *,
    customer_id: int,
    title: str = "Спилить берёзу",
    lat: float = 55.7558,
    lon: float = 37.6173,
    min_price: float | None = 1000.0,
    max_price: float | None = 5000.0,
    status: OrderStatus = OrderStatus.OPEN,
    photos: list[str] | None = None,
    created_at: datetime | None = None,
) -> Order:
    order = Order(
        title=title,
        description="Тестовое описание",
        status=status,
        min_price=min_price,
        max_price=max_price,
        deadline=datetime.now(timezone.utc) + timedelta(days=7),
        # PostGIS: порядок координат POINT(lon lat)
        location=WKTElement(f"POINT({lon} {lat})", srid=4326),
        address="Москва, тестовый адрес",
        tree_type="Берёза",
        tree_height=12.0,
        tree_diameter=35.0,
        customer_id=customer_id,
        photos=photos,
    )
    # Позволяет создавать заказы с "прошлой" датой для тестов дневной статистики
    if created_at is not None:
        order.created_at = created_at

    db.add(order)
    await db.flush()
    await db.refresh(order)
    return order


async def make_proposal(
    db: AsyncSession,
    *,
    order_id: int,
    executor_id: int,
    price: float = 5000.0,
    message: str = "Готов выполнить",
    created_at: datetime | None = None,
) -> OrderProposal:
    proposal = OrderProposal(
        proposed_price=price,
        message=message,
        order_id=order_id,
        executor_id=executor_id,
    )
    # Позволяет создавать "старые" отклики для тестов лимитов
    if created_at is not None:
        proposal.created_at = created_at

    db.add(proposal)
    await db.flush()
    await db.refresh(proposal)
    return proposal


def auth_headers(user_id: int) -> dict[str, str]:
    token = create_access_token(data={"user_id": user_id})
    return {"Authorization": f"Bearer {token}"}


@pytest_asyncio.fixture
async def customer(db: AsyncSession) -> User:
    return await make_user(db, email="cust@test.com", username="customer")


@pytest_asyncio.fixture
async def executor(db: AsyncSession) -> User:
    return await make_user(db, email="exec@test.com", username="executor")


@pytest_asyncio.fixture
async def order(db: AsyncSession, customer: User) -> Order:
    return await make_order(db, customer_id=customer.id)


@pytest_asyncio.fixture
def cust_headers(customer: User) -> dict[str, str]:
    return auth_headers(customer.id)


@pytest_asyncio.fixture
def exec_headers(executor: User) -> dict[str, str]:
    return auth_headers(executor.id)