import { useNavigate } from 'react-router'
import { useToast } from '@/app/providers'
import { resolveChatPath } from '@/features/chat/resolve-chat'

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
          void resolveChatPath(orderId).then((path) => navigate(path))
        },
      },
    })
  }
}
