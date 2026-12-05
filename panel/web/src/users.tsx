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

  useEffect(() => {
    const controller = new AbortController()
    api<{ users: User[] }>("/api/users", "GET", undefined, controller.signal)
      .then(({ users }) => setUsers(users))
      .catch(error => { if (!controller.signal.aborted) setError(errorMessage(error)) })
    return () => controller.abort()
  }, [refresh])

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

  async function update(user: User) {
    setBusy(true)
    setFeedback("")
    setError("")
    try {
      const { user: updated } = await api<{ user: User }>(
        `/api/users/${encodeURIComponent(String(user.id))}/game-admin`,
        "PUT", { gameAdmin: !user.gameAdmin },
      )
      setUsers(current => current?.map(account => account.id === updated.id ? updated : account))
      setFeedback(updated.gameAdmin ? `Права выданы: ${updated.name}.` : `Права отозваны: ${updated.name}.`)
    } catch (error) {
      setError(errorMessage(error))
    } finally {
      setBusy(false)
    }
  }

  return <section className="section" id="users">
    <h2>Пользователи</h2>
    <p className="muted">Игровой администратор открывает комнату из панели, затем вводит /admin в чате игры.</p>
    {users && <ul className="record-list">{users.map(user => (
      <li key={user.id}>
        <div>
          <strong>{user.name}</strong>
          <p className="muted">{user.owner ? "Владелец" : user.gameAdmin ? "Игровой администратор" : "Игрок"}</p>
        </div>
        {!user.owner && <Button variant="outline" type="button" disabled={busy}
          aria-label={`${user.gameAdmin ? "Отозвать" : "Выдать"} права: ${user.name}`} onClick={() => void update(user)}>
          {user.gameAdmin ? "Отозвать права" : "Выдать права"}
        </Button>}
      </li>
    ))}</ul>}
    {!users && !error && <p role="status">Загрузка пользователей…</p>}
    {!users && error && <Button type="button" variant="outline" onClick={() => {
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
