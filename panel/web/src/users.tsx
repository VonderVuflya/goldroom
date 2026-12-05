import { watchData } from "./live-data"
import { useEffect, useState, type FormEvent } from "react"
import { api, errorMessage, type User } from "./api"
import { Field } from "./components/layout"
import { Button, Input } from "./components/ui/primitives"

export function UserManagement() {
  const [users, setUsers] = useState<User[]>()
  const [busy, setBusy] = useState(false)
  const [feedback, setFeedback] = useState("")
  const [error, setError] = useState("")
  const [refresh, setRefresh] = useState(0)

  const [loadError, setLoadError] = useState("")
  useEffect(() => {
    if (!busy) return watchData<{ users: User[] }>("/api/users", data => setUsers(data.users), setLoadError)
  }, [refresh, busy])

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const data = new FormData(form)
    setBusy(true)
    setFeedback("")
    setError("")
    try {
      const { user } = await api<{ user: User }>("/api/users", "POST", {
        name: String(data.get("name")).trim(),
        password: String(data.get("password")),
      })
      setUsers(current => [...(current ?? []), user])
      form.reset()
      setFeedback(`Пользователь ${user.name} создан.`)
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return <section className="section" id="users">
    <h2>Пользователи</h2>
    <p className="muted">Игровые права выдаются в комнате, в списке подключённых игроков.</p>
    {users && <ul className="record-list">{users.map(user => (
      <li key={user.id}>
        <div>
          <strong>{user.name}</strong>
          <p className="muted">{user.owner ? "Владелец панели" : "Игрок"}</p>
        </div>
      </li>
    ))}</ul>}
    {!users && !loadError && <p role="status">Загрузка пользователей…</p>}
    {!users && loadError && <Button type="button" variant="outline" onClick={() => {
      setError("")
      setRefresh(value => value + 1)
    }}>Повторить загрузку</Button>}
    {users && <form className="actions profile" onSubmit={create}>
      <Field label="Логин нового пользователя"><Input required name="name" minLength={2} maxLength={32} autoComplete="off" /></Field>
      <Field label="Пароль нового пользователя"><Input required name="password" type="password" minLength={10} maxLength={256} autoComplete="new-password" /></Field>
      <Button disabled={busy}>Создать пользователя</Button>
    </form>}
    {feedback && <p className="notice" role="status">{feedback}</p>}
    {error && <p className="notice" role="alert">{error}</p>}
  </section>
}
