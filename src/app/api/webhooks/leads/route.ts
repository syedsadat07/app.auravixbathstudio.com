import { NextRequest, NextResponse } from 'next/server'
import { db } from '@/lib/db'
import { ApiError, jsonError } from '@/lib/auth'
import {
  importNormalizedLeadsSerial,
  normalizeBookingRow,
  normalizeMessageRow,
  type NormalizedSheetLead,
} from '@/lib/google-sheets-leads'

export const dynamic = 'force-dynamic'

/**
 * POST /api/webhooks/leads — Real-time webhook for Google Apps Script / Website forms.
 * Auth: header `x-webhook-secret` or query `?secret=...` matching `lead_webhook_secret` in Settings.
 */
export async function POST(req: NextRequest) {
  try {
    const providedSecret =
      req.headers.get('x-webhook-secret')?.trim() ||
      new URL(req.url).searchParams.get('secret')?.trim() ||
      ''

    const setting = await db.setting.findUnique({ where: { key: 'lead_webhook_secret' } })
    const expectedSecret = setting?.value?.trim() || process.env.LEAD_WEBHOOK_SECRET || ''

    if (!expectedSecret || providedSecret !== expectedSecret) {
      throw new ApiError(401, 'Invalid or missing webhook secret.')
    }

    let body: unknown
    try {
      body = await req.json()
    } catch {
      throw new ApiError(400, 'Invalid JSON body')
    }

    const items: NormalizedSheetLead[] = []
    if (body && typeof body === 'object') {
      const payload = body as Record<string, unknown>

      if (Array.isArray(payload.bookings)) {
        for (const row of payload.bookings) {
          if (row && typeof row === 'object') {
            const n = normalizeBookingRow(row as Record<string, string>)
            if (n) items.push(n)
          }
        }
      }

      if (Array.isArray(payload.messages)) {
        for (const row of payload.messages) {
          if (row && typeof row === 'object') {
            const n = normalizeMessageRow(row as Record<string, string>)
            if (n) items.push(n)
          }
        }
      }

      // Single row payload: { type?: 'booking' | 'message', ...fields } or { row: {...} }
      if (items.length === 0) {
        const single =
          payload.row && typeof payload.row === 'object'
            ? (payload.row as Record<string, string>)
            : (payload as Record<string, string>)
        const type = String(payload.type || '').toLowerCase()
        const isBooking =
          type === 'booking' ||
          Boolean(single.Reference || single.reference || single['Slot date'] || single.slotDate)
        const n = isBooking ? normalizeBookingRow(single) : normalizeMessageRow(single)
        if (n) items.push(n)
      }
    }

    if (items.length === 0) {
      return NextResponse.json({ ok: true, imported: 0, skipped: 0, createdLeads: [] })
    }

    const result = await importNormalizedLeadsSerial(items)
    return NextResponse.json({ ok: true, ...result }, { status: result.imported > 0 ? 201 : 200 })
  } catch (e) {
    return jsonError(e)
  }
}
