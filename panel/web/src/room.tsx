import { useEffect, useRef, useState, type FormEvent } from "react"
import { Clipboard, Link2, Map as MapIcon, Play, RotateCcw, Square, Upload } from "lucide-react"
import { api, errorMessage, mapName, modes, roomPath, type RecordEntry, type RoomView, type Settings, type User } from "./api"
import { Field, Header } from "./components/layout"
import { RoomMapCatalog, RoomModCatalog } from "./room-content"
import { Button, Card, Checkbox, Input, NativeSelect, Slider } from "./components/ui/primitives"

const localArtwork: Record<string, string> = { de_dust2: "/maps/de_dust2.jpg" }
const recordLabels: Record<string, string> = {
  name: "Имя", player: "Игрок", playerName: "Игрок", map: "Карта", mode: "Режим",
  startedAt: "Начало", endedAt: "Окончание", finishedAt: "Окончание",
  createdAt: "Дата", date: "Дата", at: "Дата", type: "Событие", score: "Очки", kills: "Убийства", deaths: "Смерти",
  wins: "Победы", matches: "Матчи", rounds: "Раунды", team: "Команда",
  winner: "Победитель", result: "Результат", rank: "Место",
}

function recordValue(value: unknown) {
  if (typeof value === "boolean") return value ? "Да" : "Нет"
  if (value === "match_end") return "Матч завершён"
  if (value === "round_end") return "Раунд завершён"
  return String(value ?? "—")
}

function Records({ rows, empty }: { rows: RecordEntry[]; empty: string }) {
  if (!rows.length) return <p className="muted">{empty}</p>
  const columns = [...new Set(rows.flatMap(row => Object.keys(row)))].filter(key =>
    key !== "id" && key !== "room" && rows.some(row => ["string", "number", "boolean"].includes(typeof row[key])),
  )
  if (!columns.length) return <p className="muted">Нет данных для отображения</p>
  return (
    <div className="table-scroll">
      <table>
        <thead><tr>{columns.map(key => <th key={key} scope="col">{recordLabels[key] ?? key}</th>)}</tr></thead>
        <tbody>{rows.map((row, index) => (
          <tr key={String(row.id ?? index)}>
            {columns.map(key => <td key={key}>{recordValue(row[key])}</td>)}
          </tr>
        ))}</tbody>
      </table>
    </div>
  )
}

function Console({ path }: { path: string }) {
  const [lines, setLines] = useState<string[]>([])
  const [status, setStatus] = useState("Подключение…")
  const output = useRef<HTMLPreElement>(null)
  useEffect(() => {
    const source = new EventSource(`${path}/console`)
    source.onopen = () => setStatus("Подключено")
    source.onmessage = event => {
      const element = output.current
      const follow = element && element.scrollHeight - element.clientHeight - element.scrollTop < 32
      setLines(lines => [...lines.slice(-399), event.data])
      if (follow) requestAnimationFrame(() => { if (element) element.scrollTop = element.scrollHeight })
    }
    source.onerror = () => setStatus(source.readyState === EventSource.CLOSED ? "Консоль недоступна" : "Переподключение…")
    return () => source.close()
  }, [path])
  return <><p className="muted" role="status">{status}</p><pre ref={output} tabIndex={0} aria-label="Вывод игровой консоли">{lines.join("\n") || "Ожидание сообщений…"}</pre></>
}

function NumberSelect({ value, options, unit, onChange }: { value: number; options: number[]; unit: string; onChange: (value: number) => void }) {
  return (
    <NativeSelect value={value} onChange={event => onChange(Number(event.target.value))}>
      {[...new Set([...options, value])].sort((a, b) => a - b).map(number => (
        <option key={number} value={number}>{unit === "$" ? `$${number}` : `${number} ${unit}`}</option>
      ))}
    </NativeSelect>
  )
}

export function RoomPage({ id, user }: { id: string; user: User }) {
  const path = roomPath(id)
  const [view, setView] = useState<RoomView>()
  const [loadError, setLoadError] = useState("")
  const [refresh, setRefresh] = useState(0)
  const [draft, setDraft] = useState<Partial<Settings>>({})
  const [password, setPassword] = useState("")
  const [busy, setBusy] = useState("")
  const [notice, setNotice] = useState("")
  const [invite, setInvite] = useState("")
  const [botTeam, setBotTeam] = useState("CT")
  const [consoleOpen, setConsoleOpen] = useState(false)
  const [artError, setArtError] = useState("")
  useEffect(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    async function read() {
      try {
        const data = await api<RoomView>(path, "GET", undefined, controller.signal)
        if (!controller.signal.aborted) {
          setView(data)
          setLoadError("")
        }
      } catch (error) {
        if (!controller.signal.aborted) setLoadError(errorMessage(error))
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(read, 5000)
      }
    }
    void read()
    return () => { controller.abort(); clearTimeout(timer) }
  }, [path, refresh])

  async function mutate<T>(action: string, success: string, body?: object, onSuccess?: (result: T) => void) {
    setBusy(action)
    setNotice("")
    try {
      const result = await api<T>(`${path}/${action}`, "POST", body)
      onSuccess?.(result)
      setNotice(success)
      setRefresh(value => value + 1)
    } catch (error) {
      setNotice(errorMessage(error))
    } finally {
      setBusy("")
    }
  }

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value)
      setNotice("Скопировано")
    } catch {
      setNotice("Не удалось скопировать. Выделите текст и скопируйте вручную.")
    }
  }

  if (!view) return (
    <Card>
      <Header subtitle="Counter-Strike 1.6" />
      {loadError
        ? <p role="alert">{loadError} <Button size="small" variant="outline" onClick={() => setRefresh(value => value + 1)}>Повторить</Button></p>
        : <p role="status">Загрузка комнаты…</p>}
    </Card>
  )

  const { room, state, maps, playUrl, history, leaders } = view
  const canManage = String(room.ownerId) === String(user.id)
  const settings = { ...state.settings, ...draft }
  const dirty = Object.keys(draft).length > 0 || !!password
  const map = state.map || room.map
  const mode = state.mode || room.mode
  const players = state.players ?? []
  const inviteUrl = invite ? new URL(invite, location.origin).href : ""
  const listedMap = view.content?.map
  const preparingMap = listedMap && ["preparing", "incomplete"].includes(listedMap.status) ? listedMap.id : null
  const availableMaps = [...new Set([map, ...(maps ?? []).map(mapName)])]
    .filter(name => name && (name === map || name !== preparingMap))
  const currentMap = (maps ?? []).find(entry => mapName(entry) === map)
  const artwork = (typeof currentMap === "object" ? currentMap.imageUrl : undefined) ?? localArtwork[map]
  const commands = [
    `changelevel ${map}`,
    `mp_startmoney ${settings.startMoney}`,
    `mp_freezetime ${settings.freezeTime}`,
    `sv_gravity ${settings.gravity}`,
    `mp_friendlyfire ${Number(settings.friendlyFire)}`,
    settings.private ? 'sv_password "<пароль>"' : 'sv_password ""',
    "sv_restart 1",
  ].join("\n")

  function update<K extends keyof Settings>(key: K, value: Settings[K]) {
    setDraft(current => ({ ...current, [key]: value }))
  }

  function saveSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void mutate("settings", "Настройки сохранены", {
      ...settings, ...(settings.private && password ? { password } : {}),
    }, () => { setDraft({}); setPassword("") })
  }

  function uploadMap(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    void mutate("maps", "Карта загружена", new FormData(form), () => form.reset())
  }

  return (
    <Card>
      <Header subtitle={`Counter-Strike 1.6 · ${room.name}`}>
        <span className={`badge ${state.online ? "online" : ""}`}>{state.online ? "Онлайн" : "Офлайн"}</span>
      </Header>
      {loadError && <p className="notice" role="alert">Не удалось обновить комнату. {loadError}</p>}
      <dl className="stats">
        <div><dt>Игроки</dt><dd className="player-count">{players.length}/{state.maxPlayers}</dd></div>
        <div><dt>Карта</dt><dd>{map || "—"}</dd></div>
        <div><dt>Режим</dt><dd>{mode || "—"}</dd></div>
      </dl>
      {artwork && artError !== artwork
        ? <img className="map-art" src={artwork} alt={`Карта ${map}`} onError={() => setArtError(artwork)} />
        : <div className="map-art map-empty"><MapIcon size={28} /><span>Нет изображения карты</span></div>}
      <div className="stack map-controls">
        <Field label="Текущая карта">
          <NativeSelect value={map} disabled={!canManage || !!busy} onChange={event => void mutate("map", "Смена карты запрошена", { map: event.target.value })}>
            {availableMaps.map(name => <option key={name}>{name}</option>)}
          </NativeSelect>
        </Field>
      </div>
      <section className="section">
        <h2>Настройки матча</h2>
        <form className="stack" onSubmit={saveSettings}>
          <fieldset disabled={!canManage || !!busy}>
            <div className="two-cols">
              <Field label="Стартовые деньги"><NumberSelect value={settings.startMoney} unit="$" options={[800, 1000, 2000, 4000, 8000, 16000]} onChange={value => update("startMoney", value)} /></Field>
              <Field label="Время заморозки"><NumberSelect value={settings.freezeTime} unit="сек." options={[0, 3, 5, 6, 10, 15, 20, 30, 60]} onChange={value => update("freezeTime", value)} /></Field>
            </div>
            <div className="range-field">
              <div><span>Гравитация</span><strong>{settings.gravity}</strong></div>
              <Slider value={[settings.gravity]} min={100} max={1000} step={1} disabled={!canManage || !!busy} onValueChange={([value]) => update("gravity", value)} />
              <div className="range-endpoints"><span>100</span><span>1000</span></div>
            </div>
            <div className="toggle"><Checkbox id="friendly-fire" disabled={!canManage || !!busy} checked={settings.friendlyFire} onCheckedChange={value => update("friendlyFire", value === true)} /><label htmlFor="friendly-fire">Огонь по своим</label></div>
            <div className="toggle"><Checkbox id="private-room" disabled={!canManage || !!busy} checked={settings.private} onCheckedChange={value => update("private", value === true)} /><label htmlFor="private-room">Приватный сервер</label></div>
            {canManage && settings.private && <Field label="Пароль сервера"><Input type="password" autoComplete="new-password" minLength={6} maxLength={64} pattern="[A-Za-z0-9_\-]{6,64}" title="6–64 латинских буквы, цифры, дефисы или подчёркивания" value={password} required={!state.settings.private} onChange={event => setPassword(event.target.value)} /></Field>}
          </fieldset>
          {canManage && <div className="actions"><Button disabled={!dirty || !!busy}>Сохранить настройки</Button></div>}
        </form>
      </section>
      <section className="section">
        <h2>Подключённые игроки</h2>
        {players.length ? (
          <div className="table-scroll"><table>
            <thead><tr><th scope="col">Игрок</th><th scope="col">Команда</th><th scope="col">Пинг</th>{canManage && <th scope="col" aria-label="Действия" />}</tr></thead>
            <tbody>{players.map(player => (
              <tr key={player.id}>
                <td>{player.name}</td>
                <td><span className={player.team === "CT" ? "team-ct" : player.team === "T" ? "team-t" : ""}>{player.team}</span></td>
                <td>{player.ping} мс</td>
                {canManage && <td className="row-action"><Button variant="outline" size="small" disabled={!!busy} aria-label={`Исключить ${player.name}`} onClick={() => {
                  if (window.confirm(`Исключить игрока ${player.name}?`)) void mutate("kick", "Игрок исключён", { id: player.id })
                }}>Исключить</Button></td>}
              </tr>
            ))}</tbody>
          </table></div>
        ) : <p className="muted">Подключённых игроков нет</p>}
      </section>
      {canManage && <section className="section">
        <div className="section-heading"><h2>Команды RCON</h2><Button variant="outline" size="small" onClick={() => void copy(commands)}><Clipboard size={16} /> Копировать</Button></div>
        <pre tabIndex={0}>{commands}</pre>
      </section>}
      <section className="section stack">
        <h2>Управление комнатой</h2>
        <div className="actions">
          {playUrl && <Button asChild><a href={playUrl}><Play size={16} /> Играть</a></Button>}
          {canManage && <>
            <Button disabled={!!busy || state.online} variant="outline" onClick={() => void mutate("start", "Запуск запрошен")}><Play size={16} /> Запустить</Button>
            <Button disabled={!!busy || !state.online} variant="outline" onClick={() => void mutate("stop", "Остановка запрошена")}><Square size={16} /> Остановить</Button>
            <Button disabled={!!busy || !state.online} variant="outline" onClick={() => void mutate("restart", "Раунд перезапущен")}><RotateCcw size={16} /> Перезапустить раунд</Button>
            <Button disabled={!!busy} variant="outline" onClick={() => void mutate<{ url: string }>("invite", "Приглашение создано", undefined, result => setInvite(result.url))}><Link2 size={16} /> Создать приглашение</Button>
          </>}
        </div>
        {inviteUrl && <div className="actions profile">
          <Field label="Ссылка приглашения"><Input readOnly value={inviteUrl} onFocus={event => event.target.select()} /></Field>
          <Button variant="outline" onClick={() => void copy(inviteUrl)}><Clipboard size={16} /> Копировать</Button>
        </div>}
        {canManage && <>
          {!view.content && <Field label="Режим игры">
            <NativeSelect value={mode} disabled={!!busy} onChange={event => void mutate("mode", "Режим изменён", { mode: event.target.value })}>
              {[...new Set([mode, ...modes])].filter(Boolean).map(option => <option key={option}>{option}</option>)}
            </NativeSelect>
          </Field>}
          <div className="actions">
            <Field label="Команда бота"><NativeSelect value={botTeam} onChange={event => setBotTeam(event.target.value)}>
              <option value="CT">CT</option><option value="T">T</option><option value="auto">Автовыбор</option>
            </NativeSelect></Field>
            <Button variant="outline" disabled={!!busy || !state.online} onClick={() => void mutate("bots", "Запрос на добавление бота отправлен", { team: botTeam })}>Добавить бота</Button>
          </div>
          <form className="actions upload" onSubmit={uploadMap}>
            <Field label="Файл карты"><Input type="file" name="file" accept=".bsp" required disabled={!!busy} /></Field>
            <Button variant="outline" disabled={!!busy}><Upload size={16} /> Загрузить карту</Button>
          </form>
          {view.content && <RoomMapCatalog entry={view.content.map} current={map} busy={!!busy}
            onInstall={name => void mutate("mapinstall", "Карта скачана", { map: name })}
            onSelect={name => void mutate("map", "Смена карты запрошена", { map: name })} />}
        </>}
        {!canManage && !playUrl && <p className="muted">Ссылка для игры пока недоступна.</p>}
      </section>
      {canManage && view.content && <RoomModCatalog content={view.content.mods} mode={mode} online={state.online} busy={!!busy}
        onMode={name => void mutate("mode", "Смена режима запрошена", { mode: name })}
        onMod={(mod, enabled) => void mutate("mods", "Настройка мода сохранена", { mod, enabled })} />}
      <section className="section">
        <h2>История матчей</h2>
        <Records rows={history ?? []} empty="Матчей пока нет" />
      </section>
      <section className="section">
        <h2>Таблица лидеров</h2>
        <Records rows={leaders ?? []} empty="Результатов пока нет" />
      </section>
      {canManage && <details className="section" onToggle={event => setConsoleOpen(event.currentTarget.open)}>
        <summary>Игровая консоль</summary>
        {consoleOpen && <Console path={path} />}
      </details>}
      <div className="toast-region" role="status" aria-live="polite">
        {(busy || notice) && <div className="toast">{busy ? "Запрос выполняется…" : notice}{!busy && <Button variant="outline" size="small" aria-label="Закрыть уведомление" onClick={() => setNotice("")}>×</Button>}</div>}
      </div>
    </Card>
  )
}
