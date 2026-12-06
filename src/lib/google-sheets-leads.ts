import { db } from '@/lib/db'
import { audit, nextLeadNumber } from '@/lib/auth'

export const DEFAULT_SHEET_URL =
  'https://docs.google.com/spreadsheets/d/1vmH4yrMmlD-lmnmJ6lRK-O6fJopt4cfJyi_NCZzkqfM/edit?gid=0#gid=0'

export interface SyncSheetResult {
  imported: number
  skipped: number
  createdLeads: Array<{
    leadNumber: string
    name: string
    phone: string
    status: string
    source: string
  }>
}

/** Extracts Google Spreadsheet ID from a full URL or raw ID. */
export function extractSpreadsheetId(urlOrId: string): string | null {
  const trimmed = urlOrId.trim()
  if (!trimmed) return null
  const match = /\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/.exec(trimmed)
  if (match) return match[1]
  if (/^[a-zA-Z0-9-_]{20,}$/.test(trimmed)) return trimmed
  return null
}

/** RFC-4180 compliant CSV parser handling quotes, escaped quotes, and embedded newlines. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(field.trim())
      field = ''
    } else if (ch === '\r') {
      if (text[i + 1] === '\n') i++
      row.push(field.trim())
      if (row.some((c) => c !== '')) rows.push(row)
      row = []
      field = ''
    } else if (ch === '\n') {
      row.push(field.trim())
      if (row.some((c) => c !== '')) rows.push(row)
      row = []
      field = ''
    } else {
      field += ch
    }
  }

  row.push(field.trim())
  if (row.some((c) => c !== '')) rows.push(row)
  return rows
}

const MONTHS: Record<string, number> = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11,
}

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000

function toUtcFromIST(
  year: number,
  month: number,
  day: number,
  hourRaw?: string,
  minRaw?: string,
  secRaw?: string,
  ampmRaw?: string
): Date {
  let hour = hourRaw ? Number(hourRaw) : 9
  const min = minRaw ? Number(minRaw) : 0
  const sec = secRaw ? Number(secRaw) : 0
  const ampm = ampmRaw?.toLowerCase()
  if (ampm === 'pm' && hour < 12) hour += 12
  if (ampm === 'am' && hour === 12) hour = 0
  return new Date(Date.UTC(year, month, day, hour, min, sec) - IST_OFFSET_MS)
}

/**
 * Parses IST timestamps such as:
 * - "05 Dec 2026, 8:42 pm" or "06 Dec 2026, 11:00:20 am"
 * - "06/12/2026 11:00:20" or "06/12/2026, 11:00 am" (en_GB DD/MM/YYYY)
 * - ISO timestamps
 */
export function parseSheetTimestampIST(raw?: string | null): Date | null {
  if (!raw) return null
  const s = raw.trim()
  if (!s) return null

  const textMonth =
    /^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})(?:,?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?)?$/i.exec(s)
  if (textMonth) {
    const day = Number(textMonth[1])
    const month = MONTHS[textMonth[2].toLowerCase()]
    const year = Number(textMonth[3])
    if (month !== undefined) {
      return toUtcFromIST(
        year,
        month,
        day,
        textMonth[4],
        textMonth[5],
        textMonth[6],
        textMonth[7]
      )
    }
  }

  // Strictly DD/MM/YYYY or DD-MM-YYYY (Google Sheet locale is en_GB / Asia/Calcutta)
  const dmy =
    /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})(?:,?\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?)?$/i.exec(s)
  if (dmy) {
    const day = Number(dmy[1])
    const month = Number(dmy[2]) - 1
    const year = Number(dmy[3])
    if (month >= 0 && month <= 11 && day >= 1 && day <= 31) {
      return toUtcFromIST(year, month, day, dmy[4], dmy[5], dmy[6], dmy[7])
    }
  }

  const fallback = new Date(s)
  return Number.isNaN(fallback.getTime()) ? null : fallback
}

/** Parses "Saturday, 12 December 2026" and "2:00 PM – 3:00 PM" into UTC Date (from IST). */
export function parseSlotDateIST(slotDate?: string | null, slotTime?: string | null): Date | null {
  if (!slotDate) return null
  const cleanDate = slotDate.replace(/^[A-Za-z]+,\s*/, '').trim()
  const dm = /^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/.exec(cleanDate)
  if (!dm) {
    const fallback = new Date(slotDate)
    return Number.isNaN(fallback.getTime()) ? null : fallback
  }

  const day = Number(dm[1])
  const month = MONTHS[dm[2].toLowerCase()]
  const year = Number(dm[3])
  if (month === undefined) return null

  let hour = 11
  let min = 0
  if (slotTime) {
    const tm = /(\d{1,2}):(\d{2})\s*(am|pm)/i.exec(slotTime)
    if (tm) {
      hour = Number(tm[1])
      min = Number(tm[2])
      const ampm = tm[3].toLowerCase()
      if (ampm === 'pm' && hour < 12) hour += 12
      if (ampm === 'am' && hour === 12) hour = 0
    }
  }

  const utcMs = Date.UTC(year, month, day, hour, min, 0) - (5 * 60 + 30) * 60 * 1000
  return new Date(utcMs)
}

function isTestPlaceholder(name: string, email?: string | null, page?: string | null): boolean {
  const lower = name.toLowerCase()
  if (lower.includes('(delete me)')) return true
  if (email?.toLowerCase() === 'test@example.com' || email?.toLowerCase() === 'test2@example.com') {
    if (page?.includes('localhost')) return true
  }
  return false
}

function rowsToObjects(rows: string[][]): Record<string, string>[] {
  if (rows.length < 2) return []
  const headers = rows[0].map((h) => h.trim())
  return rows.slice(1).map((r) => {
    const obj: Record<string, string> = {}
    headers.forEach((h, idx) => {
      if (h) obj[h] = (r[idx] ?? '').trim()
    })
    return obj
  })
}

function getField(row: Record<string, string>, ...candidates: string[]): string {
  for (const key of Object.keys(row)) {
    const norm = key.toLowerCase().trim()
    for (const c of candidates) {
      if (norm === c.toLowerCase()) return (row[key] ?? '').trim()
    }
  }
  return ''
}

export interface NormalizedSheetLead {
  dedupeKey: string
  name: string
  phone: string
  email: string | null
  address: string | null
  city: string | null
  source: string
  status: string
  appointmentDate: Date | null
  createdAt: Date
  notes: string
  appointmentNotes: string | null
}

export function normalizeBookingRow(row: Record<string, string>): NormalizedSheetLead | null {
  const name = getField(row, 'Name')
  const phone = getField(row, 'Phone')
  if (!name || !phone) return null

  const email = getField(row, 'Email') || null
  const page = getField(row, 'Page') || null
  if (isTestPlaceholder(name, email, page)) return null

  const ref = getField(row, 'Reference')
  const receivedAtStr = getField(row, 'Received at', 'ReceivedAt')
  const slotDateStr = getField(row, 'Slot date', 'SlotDate')
  const slotTimeStr = getField(row, 'Slot time', 'SlotTime')
  const address = getField(row, 'Visit address', 'Address') || null
  const savedPieces = getField(row, 'Saved pieces', 'SavedPieces')

  const createdAt = parseSheetTimestampIST(receivedAtStr) ?? new Date()
  const appointmentDate = parseSlotDateIST(slotDateStr, slotTimeStr)
  const dedupeKey = ref || `BOOKING-${name}-${phone}-${receivedAtStr || createdAt.toISOString()}`

  const noteParts = [
    ref ? `Website Booking Ref: ${ref}` : 'Website Booking',
    slotDateStr || slotTimeStr ? `Slot: ${[slotDateStr, slotTimeStr].filter(Boolean).join(', ')}` : '',
    savedPieces ? `Saved pieces: ${savedPieces}` : '',
    page ? `Source Page: ${page}` : '',
  ].filter(Boolean)

  let city: string | null = null
  if (address && /bengaluru|bangalore/i.test(address)) city = 'Bengaluru'

  return {
    dedupeKey,
    name,
    phone,
    email,
    address,
    city,
    source: 'Website Booking',
    status: 'NEW',
    appointmentDate,
    createdAt,
    notes: noteParts.join(' | '),
    appointmentNotes: ref
      ? `Website booking (Ref: ${ref}${slotTimeStr ? `, Slot: ${slotTimeStr}` : ''})`
      : 'Website consultation booking',
  }
}

export function normalizeMessageRow(row: Record<string, string>): NormalizedSheetLead | null {
  const name = getField(row, 'Name')
  const phone = getField(row, 'Phone')
  if (!name || !phone) return null

  const email = getField(row, 'Email') || null
  const page = getField(row, 'Page') || null
  if (isTestPlaceholder(name, email, page)) return null

  const receivedAtStr = getField(row, 'Received at', 'ReceivedAt')
  const interestedIn = getField(row, 'Interested in', 'InterestedIn')
  const message = getField(row, 'Message')

  const createdAt = parseSheetTimestampIST(receivedAtStr) ?? new Date()
  const dedupeKey = `MSG-${createdAt.toISOString().slice(0, 10)}-${name.toUpperCase()}-${phone.replace(/\s+/g, '')}`

  const noteParts = [
    interestedIn ? `Interested in: ${interestedIn}` : '',
    message ? `Message: ${message}` : '',
    page ? `Source Page: ${page}` : '',
  ].filter(Boolean)

  return {
    dedupeKey,
    name,
    phone,
    email,
    address: null,
    city: null,
    source: 'Website Message',
    status: 'NEW',
    appointmentDate: null,
    createdAt,
    notes: noteParts.join(' | '),
    appointmentNotes: null,
  }
}

/** Inserts normalized leads into DB, skipping duplicates. */
export async function importNormalizedLeads(
  items: NormalizedSheetLead[],
  actorUser?: { id: string; name: string; role: string } | null
): Promise<SyncSheetResult> {
  if (items.length === 0) return { imported: 0, skipped: 0, createdLeads: [] }

  // Fast path: load the leads that could match in ONE query and drop rows that
  // were already imported in memory. Every sheet row used to cost a DB round
  // trip on every sync; now only genuinely new rows reach the database.
  const existing = await db.lead.findMany({
    where: {
      OR: [
        { createdAt: { in: items.map((i) => i.createdAt) } },
        { source: { in: ['Website Booking', 'Website Message'] } },
      ],
    },
    select: { notes: true, createdAt: true, customer: { select: { name: true } } },
  })
  const nameTimeKey = (name: string, at: Date) => `${name.trim().toLowerCase()}|${at.getTime()}`
  const knownNameTime = new Set(existing.map((l) => nameTimeKey(l.customer.name, l.createdAt)))
  const knownNotes = existing.map((l) => l.notes ?? '').join('\n')

  let skipped = 0
  const candidates: NormalizedSheetLead[] = []
  for (const item of items) {
    const key = nameTimeKey(item.name, item.createdAt)
    if (knownNameTime.has(key) || knownNotes.includes(item.dedupeKey)) {
      skipped++
      continue
    }
    knownNameTime.add(key) // also collapses duplicate rows within the same batch
    candidates.push(item)
  }

  const createdLeads: SyncSheetResult['createdLeads'] = []
  if (candidates.length === 0) return { imported: 0, skipped, createdLeads }

  const defaultAdmin =
    actorUser ??
    (await db.user.findFirst({
      where: { role: 'SUPER_ADMIN', status: 'ACTIVE' },
      orderBy: { createdAt: 'asc' },
      select: { id: true, name: true, role: true },
    }))

  for (const item of candidates) {
    const cleanPhone = item.phone.replace(/\s+/g, '')
    const dup = await db.lead.findFirst({
      where: {
        OR: [
          { notes: { contains: item.dedupeKey } },
          {
            customer: { name: item.name, phone: item.phone },
            createdAt: item.createdAt,
          },
          {
            customer: { name: item.name },
            createdAt: item.createdAt,
          },
          ...(cleanPhone
            ? [
                {
                  customer: { phone: { contains: cleanPhone.slice(-10) }, name: item.name },
                  createdAt: item.createdAt,
                },
              ]
            : []),
        ],
      },
      select: { id: true },
    })

    if (dup) {
      skipped++
      continue
    }

    let customer = await db.customer.findFirst({
      where: { name: item.name, phone: item.phone },
    })
    if (!customer) {
      customer = await db.customer.create({
        data: {
          name: item.name,
          phone: item.phone,
          email: item.email,
          address: item.address,
          city: item.city,
        },
      })
    }

    const leadNumber = await nextLeadNumber()
    const lead = await db.lead.create({
      data: {
        leadNumber,
        customerId: customer.id,
        assignedAdminId: null,
        status: item.status,
        source: item.source,
        notes: item.notes || null,
        appointmentDate: item.appointmentDate,
        createdAt: item.createdAt,
        appointments: item.appointmentDate
          ? {
              create: {
                scheduledAt: item.appointmentDate,
                adminId: null,
                status: 'SCHEDULED',
                notes: item.appointmentNotes ?? 'Website booking',
              },
            }
          : undefined,
      },
    })

    await audit(
      defaultAdmin
        ? {
            id: defaultAdmin.id,
            name: defaultAdmin.name,
            username: '',
            email: '',
            role: defaultAdmin.role,
            status: 'ACTIVE',
            mustChangePassword: false,
          }
        : null,
      'LEAD_CREATE',
      'LEAD',
      lead.id,
      `Synced lead ${lead.leadNumber} for ${item.name} from Google Sheets (${item.source})`
    )

    createdLeads.push({
      leadNumber: lead.leadNumber,
      name: item.name,
      phone: item.phone,
      status: item.status,
      source: item.source,
    })
  }

  return {
    imported: createdLeads.length,
    skipped,
    createdLeads,
  }
}

async function fetchCsvText(url: string): Promise<string> {
  const res = await fetch(url, { cache: 'no-store', redirect: 'follow' })
  const text = await res.text()
  if (
    !res.ok ||
    res.status === 401 ||
    res.status === 403 ||
    text.trimStart().startsWith('<!DOCTYPE') ||
    text.trimStart().startsWith('<html')
  ) {
    throw new Error(
      'Google Sheet is private and blocked server access. Either set sheet sharing to "Anyone with the link (Viewer)" in Google Sheets, or configure an Apps Script Feed URL / Webhook in Settings.'
    )
  }
  return text
}

// One sync at a time per server process: callers that arrive while a sync is
// running share its result, and background polls within MIN_POLL_GAP_MS of
// the last finished sync are answered without re-downloading the sheet.
const MIN_POLL_GAP_MS = 5_000
const syncState = globalThis as unknown as {
  __sheetSyncInflight?: Promise<SyncSheetResult> | null
  __sheetSyncLastAt?: number
}

/** Pulls Bookings & Messages from a configured Apps Script JSON feed URL or public Google Sheet CSV export. */
export async function syncLeadsFromGoogleSheet(
  actorUser?: { id: string; name: string; role: string } | null,
  opts: { force?: boolean } = {}
): Promise<SyncSheetResult> {
  if (syncState.__sheetSyncInflight) return syncState.__sheetSyncInflight
  if (!opts.force && Date.now() - (syncState.__sheetSyncLastAt ?? 0) < MIN_POLL_GAP_MS) {
    return { imported: 0, skipped: 0, createdLeads: [] }
  }
  const run = runSheetSync(actorUser).finally(() => {
    syncState.__sheetSyncInflight = null
    syncState.__sheetSyncLastAt = Date.now()
  })
  syncState.__sheetSyncInflight = run
  return run
}

/** Serialises any lead import (webhook or sheet pull) so two can't insert the same row at once. */
let importChain: Promise<unknown> = Promise.resolve()
export function importNormalizedLeadsSerial(
  items: NormalizedSheetLead[],
  actorUser?: { id: string; name: string; role: string } | null
): Promise<SyncSheetResult> {
  const next = importChain.then(() => importNormalizedLeads(items, actorUser))
  importChain = next.catch(() => undefined)
  return next
}

async function runSheetSync(
  actorUser?: { id: string; name: string; role: string } | null
): Promise<SyncSheetResult> {
  const rows = await db.setting.findMany({
    where: {
      key: {
        in: [
          'google_sheet_url',
          'google_sheet_bookings_gid',
          'google_sheet_messages_gid',
          'google_sheet_feed_url',
        ],
      },
    },
  })
  const map: Record<string, string> = {}
  for (const r of rows) map[r.key] = r.value

  const feedUrl = (map.google_sheet_feed_url ?? '').trim()
  const items: NormalizedSheetLead[] = []

  if (feedUrl) {
    const res = await fetch(feedUrl, { cache: 'no-store', redirect: 'follow' })
    if (!res.ok) {
      throw new Error(`Apps Script Feed URL returned HTTP ${res.status}`)
    }
    const json = (await res.json()) as {
      bookings?: Array<Record<string, string>>
      messages?: Array<Record<string, string>>
    }
    for (const b of json.bookings ?? []) {
      const n = normalizeBookingRow(b)
      if (n) items.push(n)
    }
    for (const m of json.messages ?? []) {
      const n = normalizeMessageRow(m)
      if (n) items.push(n)
    }
    return importNormalizedLeadsSerial(items, actorUser)
  }

  const sheetUrl = (map.google_sheet_url ?? '').trim() || DEFAULT_SHEET_URL
  const sheetId = extractSpreadsheetId(sheetUrl)
  if (!sheetId) {
    throw new Error('Invalid Google Sheet URL in Settings.')
  }

  const bookingsGid = (map.google_sheet_bookings_gid ?? '').trim() || '0'
  const messagesGid = (map.google_sheet_messages_gid ?? '').trim() || '129801561'

  const csvUrl = (gid: string) =>
    `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv&gid=${encodeURIComponent(gid)}`

  // Download both tabs at the same time.
  const [bookingsCsv, messagesCsv] = await Promise.all([
    fetchCsvText(csvUrl(bookingsGid)),
    // Optional second tab; ignore if its gid is absent or fails
    messagesGid ? fetchCsvText(csvUrl(messagesGid)).catch(() => null) : Promise.resolve(null),
  ])

  for (const row of rowsToObjects(parseCsv(bookingsCsv))) {
    const n = normalizeBookingRow(row)
    if (n) items.push(n)
  }
  if (messagesCsv) {
    for (const row of rowsToObjects(parseCsv(messagesCsv))) {
      const n = normalizeMessageRow(row)
      if (n) items.push(n)
    }
  }

  return importNormalizedLeadsSerial(items, actorUser)
}
