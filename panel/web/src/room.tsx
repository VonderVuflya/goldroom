import { watchData } from "./live-data"
import { useEffect, useRef, useState, type FormEvent } from "react"
import { Clipboard, Link2, Map as MapIcon, Play, Puzzle, RotateCcw, Square, Upload } from "lucide-react"
import { api, errorMessage, mapName, roomPath, type BotDifficulty, type Player, type RecordEntry, type RoomView, type Settings, type User } from "./api"
import { Field, Header } from "./components/layout"
import { GameAdminBadge, GameAdminButton } from "./game-admin"
import { RoomMapCatalog } from "./room-content"
import { RoomModManager, roomModsAnchor } from "./room-mods"
import { Button, Card, Checkbox, Input, NativeSelect, Slider } from "./components/ui/primitives"

const localArtwork: Record<string, string> = { de_dust2: "/maps/de_dust2.jpg" }
const capacityOptions = Array.from({ length: 29 }, (_, index) => index + 4)
const difficultyLabels: Record<BotDifficulty, string> = {
  noob: "Новичок", easy: "Легко", normal: "Средне", hard: "Сложно", expert: "Эксперт",
}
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
  const [slotDraft, setSlotDraft] = useState<{ maxPlayers?: number; autoBots?: boolean; botDifficulty?: BotDifficulty }>({})
  const [consoleOpen, setConsoleOpen] = useState(false)
  const [artError, setArtError] = useState("")
  useEffect(() => {
    if (!busy) return watchData<RoomView>(path, setView, setLoadError)
  }, [path, refresh, busy])

  async function mutate<T>(action: string, success: string, body?: object, onSuccess?: (result: T) => void, method = "POST") {
    setBusy(action)
    setNotice("")
    try {
      const result = await api<T>(`${path}/${action}`, method, body)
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
  const canManageGameRoles = canManage || user.owner
  const settings = { ...state.desiredSettings, ...draft }
  const dirty = Object.keys(draft).length > 0 || !!password
  const map = state.map || room.map
  const mode = state.mode || room.mode
  const players = state.players ?? []
  const humans = players.filter(player => !player.bot)
  const bots = players.filter(player => player.bot)
  const maxPlayers = slotDraft.maxPlayers ?? state.desiredMaxPlayers
  const autoBots = slotDraft.autoBots ?? state.bots.desiredAuto
  const botDifficulty = slotDraft.botDifficulty ?? state.bots.desiredDifficulty
  const slotsChanged = maxPlayers !== state.desiredMaxPlayers || autoBots !== state.bots.desiredAuto ||
    botDifficulty !== state.bots.desiredDifficulty
  const slotsPending = state.online && state.maxPlayers !== state.desiredMaxPlayers
  const autoPending = state.bots.auto !== null && state.bots.desiredAuto !== state.bots.auto
  const difficultyPending = state.bots.difficulty !== null && state.bots.difficulty !== state.bots.desiredDifficulty
  const pendingBots = state.pendingActions.filter(action => action.action === "bots").length
  const kickPending = (player: Player) => state.pendingActions.some(action =>
    action.action === (player.bot ? "botkick" : "kick") && action.id === player.id)
  const canAddBot = !busy && state.bots.status === "ready" && !slotsPending && !autoPending &&
    state.bots.auto === false && players.length + pendingBots < state.maxPlayers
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

  function setVoiceEnabled(enabled: boolean) {
    void mutate<{ enabled: boolean; pending: boolean }>("voice", "Настройка голосового чата сохранена", { enabled }, result => {
      setView(current => current && { ...current, state: { ...current.state,
        desiredVoiceEnabled: result.enabled, voicePending: result.pending } })
    }, "PUT")
  }

  function togglePlayerVoice(player: Player) {
    const { connectionId, voiceMuted, voiceMutePending } = player
    const { instanceId } = state
    if (!connectionId || !instanceId || voiceMuted === undefined) return
    const muted = voiceMutePending ? voiceMuted : !voiceMuted
    void mutate<{ muted: boolean; pending: boolean }>("voicemute", "Настройка микрофона сохранена", {
      connectionId, instanceId, muted,
    }, result => {
      setView(current => {
        if (!current || current.state.instanceId !== instanceId) return current
        const players = current.state.players.map(entry => entry.connectionId === connectionId
          ? { ...entry, voiceMuted: result.pending ? entry.voiceMuted : result.muted, voiceMutePending: result.pending }
          : entry)
        return { ...current, state: { ...current.state, players } }
      })
    }, "PUT")
  }

  return (
    <Card>
      <Header subtitle={`Counter-Strike 1.6 · ${room.name}`}>
        <span className={`badge ${state.online ? "online" : ""}`}>{state.online ? "Онлайн" : "Офлайн"}</span>
      </Header>
      {loadError && <p className="notice" role="alert">Не удалось обновить комнату. {loadError}</p>}
      <dl className="stats">
        <div><dt>Занято мест</dt><dd className="player-count">{players.length}/{state.maxPlayers}</dd></div>
        <div><dt>Карта</dt><dd>{map || "—"}</dd></div>
        <div><dt>Режим</dt><dd>{mode || "—"}</dd></div>
      </dl>
      <nav className="room-section-links" aria-label="Разделы комнаты">
        <Button asChild variant="outline"><a href={roomModsAnchor}><Puzzle size={16} aria-hidden="true" /> Моды комнаты</a></Button>
      </nav>
      {artwork && artError !== artwork
        ? <img className="map-art" src={artwork} alt={`Карта ${map}`} onError={() => setArtError(artwork)} />
        : <div className="map-art map-empty"><MapIcon size={28} /><span>Нет изображения карты</span></div>}
      <div className="stack map-controls">
        <Field label={canManage ? "Выбор карты" : "Текущая карта"}>
          <NativeSelect value={canManage ? state.nextMap ?? map : map} disabled={!canManage || !!busy} onChange={event => void mutate("map", "Выбор карты сохранён", { map: event.target.value })}>
            {availableMaps.map(name => <option key={name}>{name}</option>)}
          </NativeSelect>
        </Field>
        {canManage && state.nextMap && <p className="muted" role="status">Карта {state.nextMap} загрузится после текущего раунда или во время ожидания соперников.</p>}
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
            {canManage && settings.private && <Field label="Пароль сервера"><Input type="password" autoComplete="new-password" minLength={6} maxLength={64} pattern="[A-Za-z0-9_\-]{6,64}" title="6–64 латинских буквы, цифры, дефисы или подчёркивания" value={password} required={!state.desiredSettings.private} onChange={event => setPassword(event.target.value)} /></Field>}
          </fieldset>
          {state.matchSettingsPending && <p className="muted" role="status">В матче настройки вступят в силу в следующем раунде. Если комната ждёт соперников, они применятся сразу. До применения приглашения используют текущие настройки доступа.</p>}
          {canManage && <div className="actions"><Button disabled={!dirty || !!busy}>Сохранить настройки</Button></div>}
        </form>
      </section>
      <section className="section stack">
        <h2>Подключённые игроки</h2>
        {canManageGameRoles ? <div className="toggle">
          <Checkbox id="room-voice" checked={state.desiredVoiceEnabled} disabled={!!busy} onCheckedChange={value => setVoiceEnabled(value === true)} />
          <label htmlFor="room-voice">Голосовой чат комнаты</label>
        </div> : <p className="muted">Голосовой чат {state.voiceEnabled ? "включён" : "выключен"}</p>}
        {canManageGameRoles && state.voicePending && <p className="muted" role="status">
          Голосовой чат пока {state.voiceEnabled ? "включён" : "выключен"}. Изменение применится в следующем раунде или во время ожидания соперников.
        </p>}
        <h3>Люди ({humans.length})</h3>
        {humans.length ? (
          <div className="table-scroll"><table>
            <thead><tr><th scope="col">Игрок</th><th scope="col">Команда</th><th scope="col">Пинг</th>{canManageGameRoles && <th scope="col" aria-label="Действия" />}</tr></thead>
            <tbody>{humans.map(player => (
              <tr key={player.connectionId ?? player.id}>
                <td>{player.name} <GameAdminBadge player={player} /></td>
                <td><span className={player.team === "CT" ? "team-ct" : player.team === "T" ? "team-t" : ""}>{player.team}</span></td>
                <td>{player.ping} мс</td>
                {canManageGameRoles && <td className="row-action">
                  <GameAdminButton player={player} roomId={room.id} />{" "}
                  {state.online && state.instanceId && player.connectionId && player.voiceMuted !== undefined && <>
                    <Button type="button" variant="outline" size="small" disabled={!!busy}
                      aria-label={`${player.voiceMutePending ? "Отменить изменение микрофона" : player.voiceMuted ? "Разрешить говорить" : "Запретить говорить"} — ${player.name}`}
                      onClick={() => togglePlayerVoice(player)}>
                      {player.voiceMutePending ? "Отменить изменение" : player.voiceMuted ? "Разрешить говорить" : "Запретить говорить"}
                    </Button>{" "}
                    {player.voiceMutePending && <span className="muted">Микрофон изменится в следующем раунде</span>}{" "}
                  </>}
                  {canManage && <Button variant="outline" size="small" disabled={!!busy || !state.instanceId || kickPending(player)}
                    aria-label={`Исключить ${player.name}`} onClick={() => {
                      if (window.confirm(`Исключить игрока ${player.name} в начале следующего раунда?`))
                        void mutate("kick", "Исключение игрока запланировано", { id: player.id, instanceId: state.instanceId, map })
                    }}>{kickPending(player) ? "Ожидает исключения" : "Исключить"}</Button>}
                </td>}
              </tr>
            ))}</tbody>
          </table></div>
        ) : <p className="muted">Подключённых игроков нет</p>}
        <h3>Боты ({bots.length})</h3>
        {bots.length ? <div className="table-scroll"><table>
          <thead><tr><th scope="col">Бот</th><th scope="col">Команда</th>{canManage && <th scope="col" aria-label="Действия" />}</tr></thead>
          <tbody>{bots.map(bot => <tr key={`${state.instanceId}:${bot.id}`}>
            <td>{bot.name}</td>
            <td><span className={bot.team === "CT" ? "team-ct" : bot.team === "T" ? "team-t" : ""}>{bot.team}</span></td>
            {canManage && <td className="row-action">
              <Button variant="outline" size="small" disabled={!!busy || !state.instanceId || kickPending(bot)} aria-label={`Исключить бота ${bot.name}`} onClick={() => {
                if (window.confirm(`Исключить бота ${bot.name} в начале следующего раунда?`))
                  void mutate("botkick", "Исключение бота запланировано", { id: bot.id, instanceId: state.instanceId, map })
              }}>{kickPending(bot) ? "Ожидает исключения" : "Исключить"}</Button>
            </td>}
          </tr>)}</tbody>
        </table></div> : <p className="muted">Ботов в комнате нет</p>}
        {state.bots.status === "missing_graph" && <p className="notice">Для карты {map} отсутствует граф навигации YaPB.</p>}
        {state.bots.status === "unavailable" && <p className="notice">YaPB недоступен.</p>}
        {canManage && <>
          <form className="stack" onSubmit={event => {
            event.preventDefault()
            void mutate("slots", "Настройки мест и ботов сохранены", { maxPlayers, autoBots, botDifficulty }, () => setSlotDraft({}))
          }}>
            <fieldset disabled={!!busy}>
              <div className="actions">
                <Field label="Максимум игроков"><NativeSelect value={maxPlayers} onChange={event => setSlotDraft(draft => ({ ...draft, maxPlayers: Number(event.target.value) }))}>
                  {capacityOptions.map(count => <option key={count} value={count}>{count}</option>)}
                </NativeSelect></Field>
                <Field label="Сложность ботов"><NativeSelect value={botDifficulty} onChange={event => setSlotDraft(draft => ({ ...draft, botDifficulty: event.target.value as BotDifficulty }))}>
                  {Object.entries(difficultyLabels).map(([level, label]) => <option key={level} value={level}>{label}</option>)}
                </NativeSelect></Field>
              </div>
              <div className="toggle"><Checkbox id="auto-bots" checked={autoBots} onCheckedChange={value => setSlotDraft(draft => ({ ...draft, autoBots: value === true }))} /><label htmlFor="auto-bots">Заполнять свободные места ботами YaPB</label></div>
            </fieldset>
            <div className="actions"><Button disabled={!slotsChanged || !!busy}>Сохранить настройки мест и ботов</Button></div>
          </form>
          {(slotsPending || autoPending || difficultyPending) && <p className="muted" role="status">Настройки мест и ботов вступят в силу в следующем раунде или сразу, если комната ждёт соперников.</p>}
          {humans.length > state.maxPlayers && <p className="muted">Подключённые игроки остаются в матче. Новые смогут войти, когда освободится место.</p>}
          {state.bots.auto && state.bots.heldSlots > 0 && <p className="muted">Оставлено мест без ботов: {state.bots.heldSlots}. Автозаполнение этих мест вернётся при смене карты, перезапуске комнаты или повторном включении автозаполнения.</p>}
          {!state.bots.desiredAuto && <div className="actions">
            <Field label="Команда бота"><NativeSelect value={botTeam} disabled={!canAddBot} onChange={event => setBotTeam(event.target.value)}>
              <option value="CT">CT</option><option value="T">T</option><option value="auto">Автовыбор</option>
            </NativeSelect></Field>
            <Button variant="outline" disabled={!canAddBot} onClick={() => void mutate("bots", "Добавление бота запланировано", {
              team: botTeam, instanceId: state.instanceId, map,
            })}>Добавить бота</Button>
          </div>}
          {pendingBots > 0 && <p className="muted" role="status">Ботов к добавлению в следующем раунде: {pendingBots}</p>}
        </>}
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
            <Button disabled={!!busy || !state.online} variant="outline" onClick={() => void mutate("restart", "Запрошен перезапуск раунда")}><RotateCcw size={16} /> Перезапустить раунд</Button>
            <Button disabled={!!busy} variant="outline" onClick={() => void mutate<{ url: string }>("invite", "Приглашение создано", undefined, result => setInvite(result.url))}><Link2 size={16} /> Создать приглашение</Button>
          </>}
        </div>
        {inviteUrl && <div className="actions profile">
          <Field label="Ссылка приглашения"><Input readOnly value={inviteUrl} onFocus={event => event.target.select()} /></Field>
          <Button variant="outline" onClick={() => void copy(inviteUrl)}><Clipboard size={16} /> Копировать</Button>
        </div>}
        {canManage && <>
          <form className="actions upload" onSubmit={uploadMap}>
            <Field label="Файл карты"><Input type="file" name="file" accept=".bsp" required disabled={!!busy} /></Field>
            <Button variant="outline" disabled={!!busy}><Upload size={16} /> Загрузить карту</Button>
          </form>
          {view.content && <RoomMapCatalog entry={view.content.map} current={map} busy={!!busy}
            onInstall={name => void mutate("mapinstall", "Карта скачана", { map: name })}
            onSelect={name => void mutate("map", "Выбор карты сохранён", { map: name })} />}
        </>}
        {!canManage && !playUrl && <p className="muted">Ссылка для игры пока недоступна.</p>}
      </section>
      <RoomModManager path={path} online={state.online} busy={!!busy} mutate={mutate} />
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
