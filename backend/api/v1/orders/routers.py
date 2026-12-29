from typing import Annotated, Optional

from fastapi import APIRouter, Depends, Query, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from core.config import settings
from core.database import db_helper
from core.errors import ForbiddenError, NotFoundError
from core.rate_limit import build_rate_limiter, enforce_rate_limit, rate_limit_key
from core.security import get_current_active_user

from ..admin.audit import AdminAuditAction, record_admin_action
from ..users.models import User
from .models import OrderStatus
from .schemas import (
	OrderCloseRequest,
	OrderConfirmResponse,
	OrderCreate,
	OrderFilters,
	OrderListResponse,
	OrderProposalCreate,
	OrderProposalResponse,
	OrderProposalUpdate,
	OrderProposalWithOrderResponse,
	OrderResponse,
	OrderUpdate,
)
from .services import OrderProposalService, OrderService

router = APIRouter(prefix="/orders", tags=["orders"])

order_write_limiter = build_rate_limiter(
	limit=settings.order_write_rate_limit,
	window_seconds=settings.order_write_rate_window_seconds,
)

# Только эти имена полей попадают в журнал: значения не сохраняются,
# описание/адрес/фото/координаты исключены как персональные и геоданные.
ORDER_AUDIT_FIELDS = {
	"title",
	"min_price",
	"max_price",
	"deadline",
	"tree_type",
	"tree_height",
	"tree_diameter",
}
PROPOSAL_AUDIT_FIELDS = {"proposed_price"}


# Эндпоинты для заказов

@router.post(
	"/",
	response_model=OrderResponse,
	summary="Создание заказа",
	description="Создание нового заказа на услуги"
)
async def create_order(
		order_data: OrderCreate,
		request: Request,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
):
	await enforce_rate_limit(
		order_write_limiter,
		rate_limit_key(request, "order_write", str(current_user.id)),
	)
	order = await OrderService.create_order(session, order_data, current_user.id)
	await session.commit()
	# Уведомляем подписчиков авто-поиска только после успешного коммита:
	# откатившийся заказ не должен порождать push, а ошибки доставки не
	# должны ломать создание заказа.
	await OrderService.notify_nearby_users(session, order)
	return order


@router.get(
	"/my",
	response_model=list[OrderResponse],
	summary="Мои заказы",
	description="Получение списка заказов текущего пользователя"
)
async def get_my_orders(
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
		order_status: Optional[OrderStatus] = Query(None, description="Фильтр по статусу заказа")
):
	return await OrderService.get_orders_by_customer(session, current_user.id, order_status)


@router.get(
	"/admin",
	response_model=OrderListResponse,
	summary="Все заказы (админ)",
	description=(
		"Получение списка всех заказов с фильтрами и пагинацией. "
		"Доступно только администраторам."
	)
)
async def get_all_orders(
		response: Response,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
		page: int = Query(1, ge=1, description="Номер страницы"),
		per_page: int = Query(20, ge=1, le=100, description="Количество элементов на странице"),
		status: Optional[OrderStatus] = Query(None, description="Фильтр по статусу заказа"),
		customer_id: Optional[int] = Query(None, description="Фильтр по заказчику"),
		tree_type: Optional[str] = Query(None, max_length=50, description="Фильтр по типу дерева"),
		search: Optional[str] = Query(None, max_length=200, description="Поиск по названию и описанию"),
		sort_by: str = Query("created_at", description="Поле для сортировки",
		                     pattern="^(created_at|deadline|min_price)$"),
		sort_order: str = Query("desc", description="Порядок сортировки", pattern="^(asc|desc)$"),
):
	if not current_user.is_admin:
		raise ForbiddenError(
			"Недостаточно прав для просмотра всех заказов",
			code="order_admin_access_denied",
			resource="order",
		)
	total, orders = await OrderService.get_all_orders(
		session,
		page=page,
		per_page=per_page,
		status=status,
		customer_id=customer_id,
		tree_type=tree_type,
		search=search,
		sort_by=sort_by,
		sort_order=sort_order,
	)
	response.headers["X-Total-Count"] = str(total)
	return OrderListResponse(orders=orders, total=total)


@router.get(
	"/available",
	response_model=list[OrderResponse],
	summary="Доступные заказы",
	description="Получение списка заказов, доступных для отправки предложений"
)
async def get_available_orders(
		response: Response,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
		radius_km: Optional[int] = Query(10, ge=1, le=50, description="Радиус поиска в км"),
		user_lat: float = Query(..., ge=-90, le=90, description="Широта пользователя"),
		user_lon: float = Query(..., ge=-180, le=180, description="Долгота пользователя"),
		min_price: Optional[float] = Query(None, ge=0, description="Минимальная цена"),
		max_price: Optional[float] = Query(None, ge=0, description="Максимальная цена"),
		tree_type: Optional[str] = Query(None, max_length=50, description="Тип дерева"),
		search: Optional[str] = Query(None, max_length=200, description="Поиск по названию и описанию"),
		max_height: Optional[float] = Query(None, gt=0, description="Максимальная высота дерева"),
		page: int = Query(1, ge=1, description="Номер страницы"),
		per_page: int = Query(20, ge=1, le=100, description="Количество элементов на странице"),
		sort_by: str = Query("created_at", description="Поле для сортировки",
		                     pattern="^(created_at|deadline|min_price)$"),
		sort_order: str = Query("desc", description="Порядок сортировки", pattern="^(asc|desc)$")
):
	filters = OrderFilters(
		radius_km=radius_km,
		user_lat=user_lat,
		user_lon=user_lon,
		min_price=min_price,
		max_price=max_price,
		tree_type=tree_type,
		search=search,
		max_height=max_height,
		page=page,
		per_page=per_page,
		sort_by=sort_by,
		sort_order=sort_order
	)
	total = await OrderService.count_available_orders(session, current_user.id, filters)
	response.headers["X-Total-Count"] = str(total)
	return await OrderService.get_available_orders(session, current_user.id, filters)


@router.get(
	"/{order_id}",
	response_model=OrderResponse,
	summary="Получение заказа по ID",
	description="Получение информации о заказе по его идентификатору"
)
async def get_order_by_id(
		order_id: int,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
):
	order = await OrderService.get_order_by_id(session, order_id)
	if not order:
		raise NotFoundError(
			"Заказ не найден",
			resource="order",
			resource_id=order_id,
		)
	return order


@router.patch(
	"/{order_id}",
	response_model=OrderResponse,
	summary="Обновление заказа",
	description="Обновление данных заказа (для админа или владельца)"
)
async def update_order(
		order_id: int,
		update_data: OrderUpdate,
		request: Request,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
):
	await enforce_rate_limit(
		order_write_limiter,
		rate_limit_key(request, "order_write", str(current_user.id)),
	)
	update_dict = update_data.model_dump(exclude_unset=True)
	changed_fields = sorted(set(update_dict) & ORDER_AUDIT_FIELDS)
	order = await OrderService.update_order(
		session, order_id, update_dict, current_user.id, current_user.is_admin
	)
	if current_user.is_admin:
		await record_admin_action(
			session,
			actor=current_user,
			action=AdminAuditAction.ORDER_UPDATE,
			target_type="order",
			target_id=order.id,
			target_label=order.title,
			changes={"fields": changed_fields} if changed_fields else None,
			request=request,
		)
	await session.commit()
	return order


@router.post(
	"/{order_id}/close",
	response_model=OrderResponse,
	summary="Закрытие заказа",
	description=(
		"Закрытие заказа (для админа или владельца). Если заказ в статусе ASSIGNED, "
		"требуется предварительное подтверждение исполнителем через /confirm."
	),
)
async def close_order(
		order_id: int,
		close_data: OrderCloseRequest,
		request: Request,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
):
		await enforce_rate_limit(
			order_write_limiter,
			rate_limit_key(request, "order_write", str(current_user.id)),
		)
		is_admin = current_user.is_admin
		before = await OrderService.get_order_by_id(session, order_id) if is_admin else None
		old_status = before.status.value if before is not None else None
		order = await OrderService.close_order(
			session, order_id, current_user.id, is_admin,
			cancellation_reason=close_data.cancellation_reason,
		)
		if is_admin:
			await record_admin_action(
				session,
				actor=current_user,
				action=AdminAuditAction.ORDER_CLOSE,
				target_type="order",
				target_id=order.id,
				target_label=order.title,
				changes={"status": {"from": old_status, "to": order.status.value}},
				request=request,
			)
		await session.commit()
		return order


@router.post(
	"/{order_id}/confirm",
	response_model=OrderConfirmResponse,
	summary="Подтверждение завершения работы исполнителем",
	description=(
		"Исполнитель подтверждает выполнение работы по заказу. "
		"Доступно только автору принятого отклика, заказ должен быть в статусе ASSIGNED."
	),
)
async def confirm_order_completion(
		order_id: int,
		request: Request,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
):
		await enforce_rate_limit(
			order_write_limiter,
			rate_limit_key(request, "order_write", str(current_user.id)),
		)
		order = await OrderService.confirm_completion(session, order_id, current_user.id)
		await session.commit()
		return OrderConfirmResponse(
			id=order.id,
			status=order.status,
			executor_confirmed_at=order.executor_confirmed_at,
		)


@router.delete(
	"/{order_id}",
	status_code=204,
	summary="Удаление заказа",
	description="Удаление заказа (для админа или владельца заказа)"
)
async def delete_order(
		order_id: int,
		request: Request,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
):
	await enforce_rate_limit(
		order_write_limiter,
		rate_limit_key(request, "order_write", str(current_user.id)),
	)
	is_admin = current_user.is_admin
	target = await OrderService.get_order_by_id(session, order_id) if is_admin else None
	target_label = target.title if target is not None else None
	await OrderService.delete_order(
		session, order_id, current_user.id, is_admin
	)
	if is_admin:
		await record_admin_action(
			session,
			actor=current_user,
			action=AdminAuditAction.ORDER_DELETE,
			target_type="order",
			target_id=order_id,
			target_label=target_label,
			request=request,
		)
	await session.commit()


# Эндпоинты для предложений

@router.post(
	"/{order_id}/proposals",
	response_model=OrderProposalResponse,
	summary="Создание предложения",
	description="Создание предложения к заказу (только для исполнителей)"
)
async def create_proposal(
		order_id: int,
		proposal_data: OrderProposalCreate,
		request: Request,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
):
	await enforce_rate_limit(
		order_write_limiter,
		rate_limit_key(request, "order_write", str(current_user.id)),
	)
	proposal = await OrderProposalService.create_proposal(
		session, proposal_data, order_id, current_user.id
	)
	# Коммитим до ответа: фронтенд сразу перезапрашивает /proposals/my,
	# иначе чтение может не увидеть ещё не закоммиченный отклик.
	await session.commit()
	return proposal


@router.post(
	"/{order_id}/proposals/{proposal_id}/accept",
	response_model=OrderProposalResponse,
	summary="Выбор исполнителя",
	description=(
		"Заказчик принимает отклик: заказ переходит в assigned, остальные отклики "
		"отклоняются, их чаты закрываются"
	),
)
async def accept_proposal(
		order_id: int,
		proposal_id: int,
		request: Request,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
):
	await enforce_rate_limit(
		order_write_limiter,
		rate_limit_key(request, "order_write", str(current_user.id)),
	)
	is_admin = current_user.is_admin
	order = await OrderService.get_order_by_id(session, order_id) if is_admin else None
	order_title = order.title if order is not None else None
	old_order_status = order.status.value if order is not None else None
	proposal = await OrderService.accept_proposal(
		session, order_id, proposal_id, current_user.id, is_admin
	)
	if is_admin:
		changes = {"status": {"from": "pending", "to": proposal.status.value}}
		if old_order_status is not None:
			changes["order_status"] = {"from": old_order_status, "to": "assigned"}
		await record_admin_action(
			session,
			actor=current_user,
			action=AdminAuditAction.PROPOSAL_ACCEPT,
			target_type="proposal",
			target_id=proposal.id,
			target_label=order_title,
			changes=changes,
			request=request,
		)
	await session.commit()
	return proposal


@router.get(
	"/{order_id}/proposals",
	response_model=list[OrderProposalResponse],
	summary="Предложения к заказу",
	description="Получение списка предложений к заказу (для админа или владельца заказа)"
)
async def get_order_proposals(
		order_id: int,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
):
	return await OrderProposalService.get_proposals_by_order(
		session, order_id, current_user.id, current_user.is_admin
	)


@router.get(
	"/proposals/my",
	response_model=list[OrderProposalWithOrderResponse],
	summary="Мои предложения",
	description="Получение списка предложений текущего пользователя"
)
async def get_my_proposals(
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
):
	return await OrderProposalService.get_proposals_by_executor(session, current_user.id)


@router.get(
	"/proposals/{proposal_id}",
	response_model=OrderProposalWithOrderResponse,
	summary="Получение предложения по ID",
	description="Получение информации о предложении по его идентификатору"
)
async def get_proposal_by_id(
		proposal_id: int,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
):
	proposal = await OrderProposalService.get_proposal_by_id(session, proposal_id)
	if not proposal:
		raise NotFoundError(
			"Предложение не найдено",
			resource="proposal",
			resource_id=proposal_id,
		)
	
	# Проверяем права доступа: либо автор предложения, либо владелец заказа, либо администратор
	if proposal.executor_id != current_user.id and proposal.order.customer_id != current_user.id and not current_user.is_admin:
		raise ForbiddenError(
			"Недостаточно прав для просмотра предложения",
			code="proposal_access_denied",
			resource="proposal",
			resource_id=proposal_id,
		)
	
	return proposal


@router.patch(
	"/proposals/{proposal_id}",
	response_model=OrderProposalResponse,
	summary="Обновление предложения",
	description="Обновление данных предложения (для автора или админа)"
)
async def update_proposal(
		proposal_id: int,
		update_data: OrderProposalUpdate,
		request: Request,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
):
	await enforce_rate_limit(
		order_write_limiter,
		rate_limit_key(request, "order_write", str(current_user.id)),
	)
	update_dict = update_data.model_dump(exclude_unset=True)
	changed_fields = sorted(set(update_dict) & PROPOSAL_AUDIT_FIELDS)
	is_admin = current_user.is_admin
	target = (
		await OrderProposalService.get_proposal_by_id(session, proposal_id)
		if is_admin
		else None
	)
	target_label = target.order.title if target is not None and target.order is not None else None
	proposal = await OrderProposalService.update_proposal(
		session, proposal_id, update_dict, current_user.id, is_admin
	)
	if is_admin:
		await record_admin_action(
			session,
			actor=current_user,
			action=AdminAuditAction.PROPOSAL_UPDATE,
			target_type="proposal",
			target_id=proposal.id,
			target_label=target_label,
			changes={"fields": changed_fields} if changed_fields else None,
			request=request,
		)
	await session.commit()
	return proposal


@router.delete(
	"/proposals/{proposal_id}",
	status_code=204,
	summary="Удаление предложения",
	description="Удаление предложения (автор или администратор)"
)
async def delete_proposal(
		proposal_id: int,
		request: Request,
		session: Annotated[AsyncSession, Depends(db_helper.session_getter)],
		current_user: Annotated[User, Depends(get_current_active_user)],
):
	await enforce_rate_limit(
		order_write_limiter,
		rate_limit_key(request, "order_write", str(current_user.id)),
	)
	is_admin = current_user.is_admin
	target = (
		await OrderProposalService.get_proposal_by_id(session, proposal_id)
		if is_admin
		else None
	)
	target_label = target.order.title if target is not None and target.order is not None else None
	await OrderProposalService.delete_proposal(
		session, proposal_id, current_user.id, is_admin
	)
	if is_admin:
		await record_admin_action(
			session,
			actor=current_user,
			action=AdminAuditAction.PROPOSAL_DELETE,
			target_type="proposal",
			target_id=proposal_id,
			target_label=target_label,
			request=request,
		)
	await session.commit()
