import { watchData } from "./live-data"
import { useEffect, useRef, useState, type FormEvent } from "react"
import { CircleAlert, Gamepad2, Puzzle, RotateCcw, Shield, Upload } from "lucide-react"
import { type ModAction, type ModLink, type RoomMod, type RoomMods } from "./api"
import { Field } from "./components/layout"
import { Button, Input } from "./components/ui/primitives"

export const roomModsAnchor = "#room-mods"
const managerAnchors = [roomModsAnchor, "#mod-installed", "#mod-catalog", "#mod-upload", "#mod-system"]

const actionLabels: Record<ModAction, string> = {
  install: "Установить",
  enable: "Включить",
  disable: "Выключить",
  uninstall: "Удалить",
}

function actionLabel(mod: RoomMod, action: ModAction) {
  return mod.kind === "mode" && action === "enable" ? "Выбрать" : actionLabels[action]
}

const actionMessages: Record<ModAction, string> = {
  install: "Установлено в выключенном состоянии",
  enable: "Включение сохранено",
  disable: "Выключение сохранено",
  uninstall: "Удалено из комнаты",
}

function needsAttention(mod: RoomMod) {
  return mod.active === true || mod.restartRequired || !!mod.runtimeError
}

function ExternalModLink({ link }: { link: ModLink }) {
  return <a href={link.url} target="_blank" rel="noopener noreferrer">{link.label}</a>
}

function ModList({ mods, busy, onAction }: {
  mods: RoomMod[]
  busy: boolean
  onAction: (mod: RoomMod, action: ModAction) => void
}) {
  return (
    <ul className="mod-list">
      {mods.map(mod => {
        const Icon = mod.kind === "mode" ? Gamepad2 : Puzzle
        const showState = mod.installed || mod.source === "system" || needsAttention(mod)
        const desired = mod.installed
          ? mod.enabled ? "Включён в настройках" : "Выключен в настройках"
          : needsAttention(mod) ? "Удалён из настроек" : "Не подключён к комнате"
        return (
          <li className="mod-item" key={mod.id}>
            <Icon className="mod-icon" size={18} aria-hidden="true" />
            <div className="mod-info">
              <strong>{mod.name}</strong>
              <p className="mod-meta">{mod.kind === "mode" ? "Игровой режим" : mod.source === "upload" ? "Загруженный плагин" : "Плагин AMX Mod X"}</p>
              {mod.description && <p className="muted">{mod.description}</p>}
              {(mod.infoLink || mod.sourceLink) && <div className="mod-jump-links">
                {mod.infoLink && <ExternalModLink link={mod.infoLink} />}
                {mod.sourceLink && <ExternalModLink link={mod.sourceLink} />}
              </div>}
              {showState && (
                <div className="mod-states">
                  <span className="mod-state">{desired}</span>
                  <span className={`mod-state${mod.active === true ? " mod-state-live" : ""}`}>
                    {mod.active === true ? "Работает" : mod.active === false ? "Не активен" : "Нет данных от движка"}
                  </span>
                  {mod.restartRequired && <span className="mod-state mod-state-wait">Ожидает применения</span>}
                </div>
              )}
              {mod.runtimeError && <p className="mod-error"><CircleAlert size={16} aria-hidden="true" /> Ошибка движка: {mod.runtimeError}</p>}
              {mod.protectedReason && <p className="mod-protection"><Shield size={16} aria-hidden="true" /> {mod.protectedReason}</p>}
            </div>
            {!!mod.actions.length && <div className="mod-actions">
              {mod.actions.map(action => (
                <Button key={action} type="button" variant={action === "install" || action === "enable" ? "default" : "outline"}
                  disabled={busy} aria-label={`${actionLabel(mod, action)} ${mod.name}`}
                  onClick={() => onAction(mod, action)}>
                  {actionLabel(mod, action)}
                </Button>
              ))}
            </div>}
          </li>
        )
      })}
    </ul>
  )
}

type Confirmation = { kind: "uninstall"; mod: RoomMod } | { kind: "restart" }
type MutateRoomMods = (action: string, success: string, body: object | undefined, onSuccess: (result: RoomMods) => void) => Promise<void>

export function RoomModManager({ path, online, busy, mutate }: {
  path: string
  online: boolean
  busy: boolean
  mutate: MutateRoomMods
}) {
  const [data, setData] = useState<RoomMods>()
  const [loadError, setLoadError] = useState("")
  const [attempt, setAttempt] = useState(0)
  const [fileError, setFileError] = useState("")
  const [confirmation, setConfirmation] = useState<Confirmation>()
  const section = useRef<HTMLElement>(null)
  const initialAnchor = useRef(location.hash)
  const systemDetails = useRef<HTMLDetailsElement>(null)
  const request = useRef<AbortController>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  const cancel = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const anchor = initialAnchor.current
    if ((!data && !loadError) || !managerAnchors.includes(anchor)) return
    initialAnchor.current = ""
    if (location.hash === anchor) {
      if (anchor === "#mod-system" && systemDetails.current) systemDetails.current.open = true
      const target = section.current?.querySelector(anchor) ?? section.current
      target?.scrollIntoView()
    }
  }, [data, loadError])

  useEffect(() => {
    if (busy) return
    const controller = new AbortController()
    request.current = controller
    return watchData<RoomMods>(`${path}/mods`, setData, setLoadError, controller)
  }, [path, busy, attempt])

  useEffect(() => {
    if (confirmation && !dialog.current?.open) {
      dialog.current?.showModal()
      cancel.current?.focus()
    }
  }, [confirmation])

  function change(action: string, success: string, body?: object, onSuccess?: () => void) {
    request.current?.abort()
    void mutate(action, success, body, result => {
      setData(result)
      setLoadError("")
      onSuccess?.()
    })
  }

  function changeMod(mod: RoomMod, action: ModAction) {
    const message = mod.kind === "mode" && action === "enable" ? "Режим выбран" : actionMessages[action]
    change("mods", `${mod.name}. ${message}`, { mod: mod.id, action })
  }

  function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const body = new FormData(form)
    const file = body.get("file")
    if (!(file instanceof File) || !file.name.toLowerCase().endsWith(".amxx") || !file.size) {
      setFileError("Выберите непустой файл .amxx.")
      return
    }
    if (file.size > 1024 * 1024) {
      setFileError("Файл должен занимать не больше 1 МиБ.")
      return
    }
    setFileError("")
    change("mods/upload", "Плагин загружен и установлен в выключенном состоянии", body, () => form.reset())
  }

  function confirm() {
    dialog.current?.close()
    if (confirmation?.kind === "uninstall") changeMod(confirmation.mod, "uninstall")
    if (confirmation?.kind === "restart") change("mods/restart", "Запрошен перезапуск игрового сервера")
  }

  const installed = data?.mods.filter(mod => mod.source !== "system" && (mod.installed || needsAttention(mod))) ?? []
  const catalog = data?.mods.filter(mod => mod.source === "catalog" && !mod.installed && !needsAttention(mod)) ?? []
  const system = data?.mods.filter(mod => mod.source === "system") ?? []
  const isReadOnly = data && !data.canRestart && !data.canUpload && data.mods.every(mod => !mod.actions.length)
  const locked = busy || !!loadError
  const canConfirm = confirmation?.kind === "uninstall"
    ? data?.mods.find(mod => mod.id === confirmation.mod.id)?.actions.includes("uninstall")
    : data?.canRestart && data.restartRequired && online
  const listProps = {
    busy: locked,
    onAction(mod: RoomMod, action: ModAction) {
      if (action === "uninstall") setConfirmation({ kind: "uninstall", mod })
      else changeMod(mod, action)
    },
  }

  return (
    <section className="section mod-manager" ref={section} id="room-mods" tabIndex={-1} aria-labelledby="room-mods-title">
      <h2 id="room-mods-title"><Puzzle size={22} aria-hidden="true" /> Моды комнаты</h2>
      {loadError && <div className="mod-notice notice">
        <p role="alert">Не удалось обновить список модов. {loadError}</p>
        <Button type="button" variant="outline" disabled={busy} onClick={() => setAttempt(value => value + 1)}>Повторить</Button>
      </div>}
      {!data && !loadError && <p role="status">Загрузка модов…</p>}
      {data && <>
        <nav className="mod-jump-links" aria-label="Разделы менеджера модов">
          <a href="#mod-installed">Установленные</a>
          <a href="#mod-catalog">Каталог</a>
          {!!system.length && <a href="#mod-system" onClick={() => {
            if (systemDetails.current) systemDetails.current.open = true
          }}>Системные</a>}
          {data.canUpload && <a href="#mod-upload">Загрузить .amxx</a>}
        </nav>
        <dl className="mod-mode">
          <div><dt>Режим в настройках</dt><dd>{data.desiredMode}</dd></div>
          <div><dt>Режим в движке</dt><dd>{data.activeMode ?? (online ? "Ожидает подтверждения" : "Сервер выключен")}</dd></div>
        </dl>
        {isReadOnly && <p className="muted">У вас есть доступ к просмотру модов этой комнаты.</p>}
        {data.restartRequired && <div className="mod-notice mod-restart">
          <div>
            <strong>{online ? "Моды применятся после текущего раунда" : "Моды применятся при следующем запуске"}</strong>
            {online && <p className="muted">Во время ожидания соперников изменения вступят в силу сразу. Сервер перезапустится, игрокам потребуется подключиться заново.</p>}
          </div>
          {data.canRestart && online && <Button type="button" variant="outline" disabled={locked}
            onClick={() => setConfirmation({ kind: "restart" })}><RotateCcw size={16} aria-hidden="true" /> Перезапустить сейчас</Button>}
        </div>}
        <div className="mod-columns">
          <section className="mod-group" id="mod-installed" tabIndex={-1} aria-labelledby="mod-installed-title">
            <h3 id="mod-installed-title">Установленные <span>{installed.length}</span></h3>
            {installed.length ? <ModList mods={installed} {...listProps} /> : <p className="muted mod-empty">Дополнительных модов пока нет.</p>}
          </section>
          <section className="mod-group" id="mod-catalog" tabIndex={-1} aria-labelledby="mod-catalog-title">
            <h3 id="mod-catalog-title">Каталог <span>{catalog.length}</span></h3>
            {!!data.communityLinks?.length && <nav className="mod-jump-links" aria-label="Сайты с модами">
              {data.communityLinks.map(link => <ExternalModLink key={link.url} link={link} />)}
            </nav>}
            {catalog.length ? <ModList mods={catalog} {...listProps} /> : <p className="muted mod-empty">Все моды из каталога установлены.</p>}
          </section>
        </div>
        {data.canUpload && <form className="mod-upload" id="mod-upload" tabIndex={-1} onSubmit={upload}>
          <Field label="Свой плагин AMX Mod X">
            <Input type="file" name="file" accept=".amxx" required disabled={locked}
              aria-describedby={fileError ? "mod-file-hint mod-file-error" : "mod-file-hint"}
              aria-invalid={fileError ? true : undefined}
              onChange={() => setFileError("")} />
          </Field>
          <Field label="Ссылка на первоисточник (необязательно)">
            <Input type="url" name="sourceUrl" placeholder="https://" disabled={locked} />
          </Field>
          <p className="muted mod-file-hint" id="mod-file-hint">Один файл .amxx до 1 МиБ. После загрузки плагин выключен.</p>
          {fileError && <p className="mod-error" id="mod-file-error" role="alert">{fileError}</p>}
          <Button type="submit" variant="outline" disabled={locked}><Upload size={16} aria-hidden="true" /> Загрузить плагин</Button>
        </form>}
        {!!system.length && <details className="mod-system" id="mod-system" ref={systemDetails}>
          <summary>Системные моды <span>{system.length}</span></summary>
          <ModList mods={system} {...listProps} />
        </details>}
      </>}
      <dialog ref={dialog} className="mod-dialog" aria-labelledby="mod-dialog-title" aria-describedby="mod-dialog-details"
        onClose={() => setConfirmation(undefined)}>
        {confirmation && <>
          <h3 id="mod-dialog-title">{confirmation.kind === "uninstall" ? `Удалить «${confirmation.mod.name}»?` : "Перезапустить игровой сервер?"}</h3>
          <p id="mod-dialog-details">{confirmation.kind === "restart"
            ? "Текущий матч завершится, игроки отключатся. При запуске сервер применит сохранённый набор модов."
            : confirmation.mod.source === "upload"
              ? "Плагин и его файл будут удалены из комнаты. Чтобы вернуть плагин, загрузите файл снова."
              : "Мод будет удалён из комнаты. Его можно снова установить из каталога."}</p>
          <div className="mod-dialog-actions">
            <Button type="button" variant="outline" ref={cancel} onClick={() => dialog.current?.close()}>Отмена</Button>
            <Button type="button" variant="danger" disabled={locked || !canConfirm} onClick={confirm}>
              {confirmation.kind === "uninstall" ? "Удалить мод" : "Перезапустить сервер"}
            </Button>
          </div>
        </>}
      </dialog>
    </section>
  )
}
