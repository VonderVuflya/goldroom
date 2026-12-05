import { Crown } from "lucide-react"
import { useState } from "react"
import { api, errorMessage, roomPath, type Id, type Player } from "./api"
import { Button } from "./components/ui/primitives"

export function GameAdminBadge({ player }: { player: Player }) {
  if (!player.gameAdmin) return null
  return <Crown className="game-admin-badge" aria-label="Игровой администратор" role="img" />
}

export function GameAdminButton({ player, roomId }: { player: Player; roomId: Id }) {
  const [submitted, setSubmitted] = useState<{ revision: string; until: number }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const { connectionId, roleRevision, gameAdmin, rolePending } = player
  if (!connectionId || !roleRevision) return null
  const waiting = busy || rolePending || submitted?.revision === roleRevision && submitted.until > Date.now()
  const label = gameAdmin ? "Отозвать права" : "Сделать админом"

  async function toggle() {
    setBusy(true)
    setError("")
    try {
      await api(roomPath(roomId) + "/gameadmin", "PUT", { connectionId, roleRevision, gameAdmin: !gameAdmin })
      setSubmitted({ revision: roleRevision!, until: Date.now() + 3000 })
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return <>
    <Button variant="outline" size="small" disabled={waiting} aria-label={`${label} — ${player.name}`} onClick={() => void toggle()}>
      {waiting ? "Применение…" : label}
    </Button>
    {error && <span className="notice" role="alert">{error}</span>}
  </>
}
