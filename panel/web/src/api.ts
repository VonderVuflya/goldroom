import type { RoomContent } from "./room-content"

export const modes = ["Classic", "Deathmatch", "GunGame", "Zombie"] as const
export type Id = string | number
export type User = { id: Id; name: string; nickname: string; owner: boolean }
export type Room = { id: Id; name: string; ownerId: Id; mode: string; map: string; online: boolean; humans: number; bots: number; maxPlayers: number }
export type Settings = {
  startMoney: number
  freezeTime: number
  gravity: number
  friendlyFire: boolean
  private: boolean
}
export type BotDifficulty = "noob" | "easy" | "normal" | "hard" | "expert"
export type Player = {
  id: Id
  name: string
  team: string
  ping: number
  bot?: boolean
  connectionId?: string
  gameAdmin?: boolean
  roleRevision?: string
  rolePending?: boolean
  voiceMuted?: boolean
  voiceMutePending?: boolean
}
export type MapEntry = string | { name: string; imageUrl?: string }
export type RecordEntry = Record<string, unknown>
export type ModAction = "install" | "enable" | "disable" | "uninstall"
export type ModLink = { label: string; url: string }
export type RoomMod = {
  id: string
  name: string
  description: string
  kind: "mode" | "plugin"
  source: "system" | "catalog" | "upload"
  sourceLink?: ModLink
  infoLink?: ModLink
  installed: boolean
  enabled: boolean
  active: boolean | null
  protectedReason: string | null
  runtimeError: string | null
  actions: ModAction[]
  restartRequired: boolean
}
export type RoomMods = {
  mods: RoomMod[]
  communityLinks?: ModLink[]
  desiredMode: string
  activeMode: string | null
  restartRequired: boolean
  canUpload: boolean
  canRestart: boolean
}
export type RoomView = {
  room: Room
  state: SettingsState
  maps: MapEntry[]
  history: RecordEntry[]
  leaders: RecordEntry[]
  playUrl?: string | null
  content?: RoomContent
}

type SettingsState = {
  online: boolean
  voiceEnabled: boolean
  desiredVoiceEnabled: boolean
  voicePending: boolean
  nextMap: string | null
  pendingActions: ({ action: "bots" } | { action: "kick" | "botkick"; id: Id })[]
  instanceId: string | null
  map: string
  mode: string
  maxPlayers: number
  desiredMaxPlayers: number
  bots: {
    desiredAuto: boolean
    auto: boolean | null
    desiredDifficulty: BotDifficulty
    difficulty: BotDifficulty | null
    status: "offline" | "ready" | "missing_graph" | "unavailable"
    heldSlots: number
  }
  players: Player[]
  settings: Settings
  desiredSettings: Settings
  matchSettingsPending: boolean
}

export function mapName(map: MapEntry) {
  return typeof map === "string" ? map : map.name
}

export function roomPath(id: Id) {
  return `/api/rooms/${encodeURIComponent(String(id))}`
}

export async function api<T>(path: string, method = "GET", data?: object, signal?: AbortSignal): Promise<T> {
  const multipart = data instanceof FormData
  const response = await fetch(path, {
    method,
    signal,
    credentials: "same-origin",
    cache: "no-store",
    headers: data && !multipart ? { "Content-Type": "application/json" } : undefined,
    body: multipart ? data : data ? JSON.stringify(data) : undefined,
  })
  const contentType = response.headers.get("content-type") ?? ""
  const result = contentType.includes("json") ? await response.json() : null
  if (!response.ok) {
    const message = result?.error ?? result?.message
    throw new Error(typeof message === "string" ? message : `Ошибка запроса (${response.status})`)
  }
  if (method === "GET" && result === null) throw new Error("Сервер вернул ответ в неподдерживаемом формате")
  return result as T
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : "Не удалось выполнить запрос"
}
