import { useNavigate } from 'react-router'
import { fetchChats } from '@/api/chats'
import { useToast } from '@/app/providers'

/** How long the "go to chat" toast stays visible after a proposal is sent. */
export const PROPOSAL_CREATED_TOAST_MS = 8_000

/**
 * Shows the post-proposal toast with a "Перейти в чат" action. The chat for
 * the proposal exists immediately, so the action resolves its id by order.
 */
export function useProposalCreatedToast() {
  const toast = useToast()
  const navigate = useNavigate()

  return (orderId: number): void => {
    toast.show('Отклик отправлен', {
      durationMs: PROPOSAL_CREATED_TOAST_MS,
      action: {
        label: 'Перейти в чат',
        onClick: () => {
          void fetchChats()
            .then((chats) => {
              const chat = chats.find((item) => item.order_id === orderId)
              navigate(chat ? `/chats/${chat.id}` : '/chats')
            })
            .catch(() => navigate('/chats'))
        },
      },
    })
  }
}
