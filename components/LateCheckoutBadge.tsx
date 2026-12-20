export default function LateCheckoutBadge({compact = false}: {compact?: boolean}) {
  const label = 'Late checkout · 12 PM'
  return <span title={label} aria-label={label} style={{
    display:'inline-block', marginInlineStart:4, padding:'3px 7px', borderRadius:8,
    background:'#fff1c2', color:'#794100', border:'1px solid #ecc570',
    fontSize:12, fontWeight:700, lineHeight:1.25, whiteSpace:'nowrap', verticalAlign:'middle'
  }}>{compact ? '12 PM' : label}</span>
}
