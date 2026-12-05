import { Field } from "./components/layout"
import { Button, Checkbox, NativeSelect } from "./components/ui/primitives"

export type RoomContent = {
  map: {
    id: string
    name: string
    source: string
    status: "available" | "different" | "preparing" | "incomplete" | "ready"
  }
  mods: {
    gameplay: { name: string; description: string }[]
    visuals: { id: string; name: string; description: string; enabled: boolean; active: boolean | null }[]
  }
}

export function RoomModCatalog({ content, mode, online, busy, onMode, onMod }: {
  content: RoomContent["mods"]
  mode: string
  online: boolean
  busy: boolean
  onMode: (name: string) => void
  onMod: (mod: string, enabled: boolean) => void
}) {
  const selected = content.gameplay.find(option => option.name === mode)
  return (
    <section className="section stack">
      <h2>Моды комнаты</h2>
      <Field label="Игровой режим">
        <NativeSelect value={mode} disabled={busy} onChange={event => onMode(event.target.value)}>
          {content.gameplay.map(option => <option key={option.name}>{option.name}</option>)}
        </NativeSelect>
      </Field>
      {selected && <p className="muted">{selected.description}</p>}
      <h3>Визуальные моды</h3>
      {content.visuals.map(mod => (
        <div className="stack" key={mod.id}>
          <div className="toggle">
            <Checkbox id={`mod-${mod.id}`} checked={mod.enabled} disabled={busy}
              aria-describedby={`mod-description-${mod.id}`}
              onCheckedChange={value => onMod(mod.id, value === true)} />
            <label htmlFor={`mod-${mod.id}`}>{mod.name}</label>
          </div>
          <p className="muted" id={`mod-description-${mod.id}`}>{mod.description}</p>
          {mod.active !== mod.enabled && (online || mod.enabled) && (
            <p className="muted" role="status">{online ? "Ожидает применения на сервере" : "Сохранено для следующего запуска"}</p>
          )}
        </div>
      ))}
    </section>
  )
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
