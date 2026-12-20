// Hotel wall-clock values, independent of the device's time zone.
export const defaultCheckout = '12:00'
export const checkoutOptions = Array.from({length: 51}, (_, i) => {
  const minutes = 11 * 60 + (i + 1) * 15
  return Math.floor(minutes / 60) + ':' + String(minutes % 60).padStart(2, '0')
})

export function checkoutClock(time?: string | null) {
  const [hour, minute] = (time || defaultCheckout).split(':').map(Number)
  return (hour % 12 || 12) + (minute ? ':' + String(minute).padStart(2,'0') : '') + (hour >= 12 ? ' PM' : ' AM')
}

export function checkoutLabel(time: string) {
  return 'Late checkout · ' + checkoutClock(time)
}
