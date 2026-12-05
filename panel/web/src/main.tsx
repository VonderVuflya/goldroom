import { watchData } from "./live-data"
import { useEffect, useState, type FormEvent } from "react"
import { createRoot } from "react-dom/client"
import { ArrowLeft, Plus, Puzzle } from "lucide-react"
import { api, errorMessage, modes, type Room, type User } from "./api"
import { Button, Card, Input, NativeSelect } from "./components/ui/primitives"
import { RoomPage } from "./room"
import { roomModsAnchor } from "./room-mods"
import { UserManagement } from "./users"
import { Field, Header } from "./components/layout"
import "./style.css"

function Auth({ onLogin }: { onLogin: (user: User) => void }) {
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setPending(true)
    setError("")
    try {
      await api("/api/login", "POST", {
        name: String(form.get("name")).trim(),
        password: String(form.get("password")),
      }, AbortSignal.timeout(10_000))
      const { user } = await api<{ user: User | null }>("/api/me", "GET", undefined, AbortSignal.timeout(10_000))
      if (!user) throw new Error("Сессия входа недоступна")
      onLogin(user)
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setPending(false)
    }
  }

  return (
    <Card className="auth">
      <Header subtitle="Counter-Strike 1.6" />
      <section className="section">
        <h2>Вход</h2>
        <form className="stack" onSubmit={submit}>
          <Field label="Логин"><Input required name="name" autoComplete="username" /></Field>
          <Field label="Пароль"><Input required maxLength={256} name="password" type="password" autoComplete="current-password" /></Field>
          {error && <p role="status">{error}</p>}
          <div className="actions">
            <Button disabled={pending}>{pending ? "Вход…" : "Войти"}</Button>
          </div>
        </form>
      </section>
    </Card>
  )
}

function Lobby({ user, open, onUser }: { user: User; open: (id: string) => void; onUser: (user: User) => void }) {
  const [rooms, setRooms] = useState<Room[]>()
  const [canHost, setCanHost] = useState(false)
  const [loadError, setLoadError] = useState("")
  const [feedback, setFeedback] = useState("")
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState(0)
  useEffect(() => watchData<{ rooms: Room[], canHost: boolean }>(
    "/api/rooms", result => { setRooms(result.rooms); setCanHost(result.canHost) }, setLoadError,
  ), [retry])

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setFeedback("")
    try {
      const result = await api<{ id?: Room["id"]; room?: Room }>("/api/rooms", "POST", {
        name: String(form.get("name")).trim(),
        map: String(form.get("map")).trim(),
        mode: String(form.get("mode")),
      })
      const id = result?.room?.id ?? result?.id
      if (id !== undefined) open(String(id))
      else {
        const { rooms } = await api<{ rooms: Room[] }>("/api/rooms")
        setRooms(rooms ?? [])
        setFeedback("Комната создана")
      }
    } catch (error) {
      setFeedback(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  async function saveProfile(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = new FormData(event.currentTarget)
    setBusy(true)
    setFeedback("")
    try {
      const { user } = await api<{ user: User }>("/api/me", "PATCH", { nickname: String(form.get("nickname")).trim() })
      onUser(user)
      setFeedback("Профиль обновлён")
    } catch (error) {
      setFeedback(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card>
      <Header subtitle="Counter-Strike 1.6" />
      <section className="section">
        <h2>Игровые комнаты</h2>
        {loadError && <p role="alert">{loadError} <Button size="small" variant="outline" onClick={() => setRetry(value => value + 1)}>Повторить</Button></p>}
        {!rooms && !loadError && <p role="status">Загрузка комнат…</p>}
        {!!rooms && !rooms.length && <p className="muted">Доступных комнат пока нет.</p>}
        {!!rooms?.length && <ul className="record-list">{rooms.map(room => (
          <li key={room.id}>
            <div>
              <strong>{room.name}</strong>
              <p className="muted">{room.map} / {room.mode}</p>
              <p className="muted">{room.online
                ? `Игроки: ${room.humans} · Боты: ${room.bots} · Мест: ${room.maxPlayers}`
                : "Сервер остановлен"}</p>
            </div>
            <div className="actions room-links">
              <Button variant="outline" onClick={() => open(String(room.id))}>Открыть</Button>
              <Button asChild variant="outline">
                <a aria-label={`Моды комнаты «${room.name}»`} href={`?room=${encodeURIComponent(String(room.id))}${roomModsAnchor}`}>
                  <Puzzle size={16} aria-hidden="true" /> Моды
                </a>
              </Button>
            </div>
          </li>
        ))}</ul>}
      </section>
      {canHost && <section className="section">
        <h2>Создать комнату</h2>
        <form className="stack" onSubmit={create}>
          <div className="create-grid">
            <Field label="Название"><Input name="name" minLength={2} maxLength={32} required /></Field>
            <Field label="Карта"><Input name="map" defaultValue="de_dust2" required /></Field>
            <Field label="Режим"><NativeSelect name="mode">{modes.map(mode => <option key={mode}>{mode}</option>)}</NativeSelect></Field>
          </div>
          <div className="actions"><Button disabled={busy}><Plus size={16} /> Создать комнату</Button></div>
        </form>
      </section>}
      <section className="section">
        <h2>Профиль</h2>
        <p className="muted">Ник видят игроки в матче. Для входа в панель используется логин {user.name}.</p>
        <form className="actions profile" onSubmit={saveProfile}>
          <Field label="Ник в игре"><Input key={user.nickname} name="nickname" required maxLength={31} defaultValue={user.nickname} /></Field>
          <Button variant="outline" disabled={busy}>Сохранить ник</Button>
        </form>
      </section>
      {feedback && <p className="notice" role="status">{feedback}</p>}
      {user.owner && <UserManagement />}
    </Card>
  )
}

function App() {
  const [user, setUser] = useState<User | null>()
  const [error, setError] = useState("")
  const [loggingOut, setLoggingOut] = useState(false)
  const [roomId, setRoomId] = useState(() => new URLSearchParams(location.search).get("room"))
  const [retry, setRetry] = useState(0)
  const signedIn = !!user
  useEffect(() => watchData<{ user: User | null }>("/api/me", ({ user: current }) => {
    setUser(current)
  }, setError, undefined, signedIn ? 10_000 : 30_000), [retry, signedIn])
  useEffect(() => {
    function restore() { setRoomId(new URLSearchParams(location.search).get("room")) }
    window.addEventListener("popstate", restore)
    return () => window.removeEventListener("popstate", restore)
  }, [])

  function navigate(id: string | null) {
    const url = new URL(location.href)
    if (id !== null) url.searchParams.set("room", id)
    else url.searchParams.delete("room")
    url.hash = ""
    history.pushState(null, "", url)
    setRoomId(id)
  }

  async function logout() {
    setLoggingOut(true)
    setError("")
    try {
      await api("/api/logout", "POST")
      setUser(null)
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setLoggingOut(false)
    }
  }

  return (
    <main>
      {user && (
        <nav className="toolbar" aria-label="Навигация панели">
          {roomId && <Button variant="outline" size="small" onClick={() => navigate(null)}><ArrowLeft size={16} /> Комнаты</Button>}
          {user.owner && !roomId && <Button asChild variant="outline" size="small"><a href="#users">Пользователи</a></Button>}
          <span className="account">{user.name}</span>
          <Button variant="outline" size="small" onClick={logout} disabled={loggingOut}>Выйти</Button>
        </nav>
      )}
      {error && <p className="notice" role="alert">{error} {user === undefined && <Button size="small" variant="outline" onClick={() => setRetry(value => value + 1)}>Повторить</Button>}</p>}
      {user === undefined && !error && <Card><p role="status">Загрузка панели…</p></Card>}
      {user === null && <Auth onLogin={setUser} />}
      {user && (roomId
        ? <RoomPage key={roomId} id={roomId} user={user} />
        : <Lobby user={user} open={navigate} onUser={setUser} />)}
    </main>
  )
}

createRoot(document.getElementById("root")!).render(<App />)
