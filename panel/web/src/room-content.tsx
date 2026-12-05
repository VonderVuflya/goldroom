import { Button } from "./components/ui/primitives"

export type RoomContent = {
  map: {
    id: string
    name: string
    source: string
    status: "available" | "different" | "preparing" | "incomplete" | "ready"
  }
}

export function RoomMapCatalog({ entry, current, busy, onInstall, onSelect }: {
  entry: RoomContent["map"]
  current: string
  busy: boolean
  onInstall: (map: string) => void
  onSelect: (map: string) => void
}) {
  const status = {
    available: "Доступна для установки",
    different: "В комнате уже есть другая версия",
    preparing: "Готовятся файлы для игры в браузере…",
    incomplete: "В игровых файлах сервера не хватает ресурсов карты",
    ready: current === entry.id ? "Текущая карта" : "Установлена",
  }[entry.status]
  return (
    <div className="stack">
      <h3>Каталог карт</h3>
      <div className="section-heading">
        <div>
          <strong>{entry.name} <code>{entry.id}</code></strong>
          <p className="muted" role="status">{status}</p>
          <a href={entry.source} target="_blank" rel="noreferrer">BSP на зеркале</a>
        </div>
        {entry.status === "available" && <Button variant="outline" disabled={busy} onClick={() => onInstall(entry.id)}>Установить</Button>}
        {entry.status === "ready" && current !== entry.id && <Button variant="outline" disabled={busy} onClick={() => onSelect(entry.id)}>Выбрать карту</Button>}
      </div>
    </div>
  )
}
