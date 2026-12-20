import {defaultCheckout} from '@/lib/checkout-clock'
import type { createSupabaseAdmin } from '@/lib/supabase/admin'

// A room can have a checkout without an incoming reservation. Never carry
// the flag forward from another date or derive it from the arrival time.
export async function loadLateCheckouts(admin: ReturnType<typeof createSupabaseAdmin>, start: string, end = start) {
  const { data, error } = await admin.from('room_ops_details')
    .select('service_date,room_id,late_checkout_time').eq('late_checkout', true)
    .gte('service_date', start).lte('service_date', end)
  if (error) throw new Error('Could not load late checkouts')
  const times = new Map<string,string>(data.map(row => [row.service_date + '|' + row.room_id, row.late_checkout_time || defaultCheckout]))
  return (roomId: string, day = start) => times.get(day + '|' + roomId) ?? null
}
