'use client'

import { useState } from 'react'
import { toast } from 'sonner'
import { Copy, FileSpreadsheet, Loader2, RefreshCw, Sparkles } from 'lucide-react'

import { apiPost } from '@/lib/client'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

interface GoogleSheetsSettingsProps {
  sheetUrl: string
  bookingsGid: string
  messagesGid: string
  feedUrl: string
  webhookSecret: string
  onChange: (
    key:
      | 'google_sheet_url'
      | 'google_sheet_bookings_gid'
      | 'google_sheet_messages_gid'
      | 'google_sheet_feed_url'
      | 'lead_webhook_secret',
    value: string
  ) => void
}

export default function GoogleSheetsSettings({
  sheetUrl,
  bookingsGid,
  messagesGid,
  feedUrl,
  webhookSecret,
  onChange,
}: GoogleSheetsSettingsProps) {
  const [syncing, setSyncing] = useState(false)

  const webhookEndpoint =
    typeof window !== 'undefined'
      ? `${window.location.origin}/api/webhooks/leads`
      : 'https://app.auravixbathstudio.com/api/webhooks/leads'

  const appsScriptSnippet = `function onSheetChange(e) {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  function readTab(name) {
    var sh = ss.getSheetByName(name);
    if (!sh) return [];
    var vals = sh.getDataRange().getDisplayValues();
    if (vals.length < 2) return [];
    var headers = vals[0];
    return vals.slice(1).map(function(r) {
      var obj = {};
      headers.forEach(function(h, i) { if (h) obj[h] = r[i] || ''; });
      return obj;
    });
  }
  UrlFetchApp.fetch('${webhookEndpoint}', {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-webhook-secret': '${webhookSecret || 'SET_SECRET_IN_SETTINGS'}' },
    payload: JSON.stringify({ bookings: readTab('Bookings'), messages: readTab('Messages') }),
    muteHttpExceptions: true
  });
}

function doGet() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  function readTab(name) {
    var sh = ss.getSheetByName(name);
    if (!sh) return [];
    var vals = sh.getDataRange().getDisplayValues();
    if (vals.length < 2) return [];
    var headers = vals[0];
    return vals.slice(1).map(function(r) {
      var obj = {};
      headers.forEach(function(h, i) { if (h) obj[h] = r[i] || ''; });
      return obj;
    });
  }
  return ContentService.createTextOutput(
    JSON.stringify({ bookings: readTab('Bookings'), messages: readTab('Messages') })
  ).setMimeType(ContentService.MimeType.JSON);
}`

  async function handleSyncNow() {
    setSyncing(true)
    try {
      const res = await apiPost<{ ok: boolean; imported: number; skipped: number }>(
        '/api/leads/sync-sheet',
        {}
      )
      if (res.imported > 0) {
        toast.success(`Imported ${res.imported} new lead${res.imported === 1 ? '' : 's'} from Google Sheets.`)
      } else {
        toast.info('All Google Sheet leads are already synced.')
      }
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'Sync failed')
    } finally {
      setSyncing(false)
    }
  }

  function copyText(text: string, label: string) {
    navigator.clipboard.writeText(text)
    toast.success(`${label} copied`)
  }

  function generateSecret() {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'
    let out = 'avx_'
    for (let i = 0; i < 24; i++) out += chars[Math.floor(Math.random() * chars.length)]
    onChange('lead_webhook_secret', out)
  }

  return (
    <Card className="gap-0 rounded-2xl p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700">
            <FileSpreadsheet className="size-5" />
          </div>
          <div>
            <h2 className="font-bold text-foreground">Google Sheets &amp; Website Lead Sync</h2>
            <p className="text-xs text-muted-foreground">
              Automatically pull Bookings &amp; Messages from your Google Sheet or receive instant webhooks.
            </p>
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={() => void handleSyncNow()}
          disabled={syncing}
          className="min-h-10 gap-2 font-semibold"
        >
          {syncing ? <Loader2 className="size-4 animate-spin" /> : <RefreshCw className="size-4" />}
          {syncing ? 'Syncing…' : 'Sync Leads Now'}
        </Button>
      </div>

      <div className="mt-5 grid gap-4 md:grid-cols-2">
        <div className="space-y-2 md:col-span-2">
          <Label htmlFor="s-sheet-url">Google Sheet URL</Label>
          <Input
            id="s-sheet-url"
            value={sheetUrl}
            onChange={(e) => onChange('google_sheet_url', e.target.value)}
            placeholder="https://docs.google.com/spreadsheets/d/.../edit"
            className="h-11 font-mono text-xs"
          />
          <p className="text-xs text-muted-foreground">
            Works automatically when the sheet is shared as <b>Anyone with the link → Viewer</b>, or via Apps Script below.
          </p>
        </div>

        <div className="space-y-2">
          <Label htmlFor="s-bookings-gid">Bookings Tab GID</Label>
          <Input
            id="s-bookings-gid"
            value={bookingsGid}
            onChange={(e) => onChange('google_sheet_bookings_gid', e.target.value)}
            placeholder="0"
            className="h-11 font-mono"
          />
        </div>

        <div className="space-y-2">
          <Label htmlFor="s-messages-gid">Messages Tab GID</Label>
          <Input
            id="s-messages-gid"
            value={messagesGid}
            onChange={(e) => onChange('google_sheet_messages_gid', e.target.value)}
            placeholder="129801561"
            className="h-11 font-mono"
          />
        </div>

        <div className="space-y-2 md:col-span-2">
          <Label htmlFor="s-feed-url">Apps Script JSON Feed URL (For Private Sheets)</Label>
          <Input
            id="s-feed-url"
            value={feedUrl}
            onChange={(e) => onChange('google_sheet_feed_url', e.target.value)}
            placeholder="https://script.google.com/macros/s/.../exec"
            className="h-11 font-mono text-xs"
          />
        </div>

        <div className="space-y-2 md:col-span-2">
          <Label htmlFor="s-webhook-secret">Webhook Secret (For Real-Time Push)</Label>
          <div className="flex gap-2">
            <Input
              id="s-webhook-secret"
              value={webhookSecret}
              onChange={(e) => onChange('lead_webhook_secret', e.target.value)}
              placeholder="Click Generate to create a secret"
              className="h-11 font-mono text-xs"
            />
            <Button type="button" variant="outline" onClick={generateSecret} className="min-h-11 shrink-0 gap-1.5">
              <Sparkles className="size-4" />
              Generate
            </Button>
          </div>
        </div>

        <div className="space-y-2 rounded-xl border bg-muted/40 p-3 md:col-span-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-semibold text-foreground">
              Private Sheet Auto-Sync (Google Apps Script)
            </p>
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="h-8 gap-1.5 text-xs"
              onClick={() => copyText(appsScriptSnippet, 'Apps Script code')}
            >
              <Copy className="size-3.5" />
              Copy Apps Script
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">
            In your Google Sheet go to <b>Extensions → Apps Script</b>, paste this code, save settings above, and add an <b>On change</b> trigger for <code>onSheetChange</code> (or deploy as Web App and paste the URL in Feed URL above).
          </p>
        </div>
      </div>
    </Card>
  )
}
