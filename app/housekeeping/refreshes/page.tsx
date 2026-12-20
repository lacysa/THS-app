import { redirect } from 'next/navigation'
import StaffShell from '@/components/StaffShell'
import { getStaffAccess } from '@/lib/access'
import TodaysCleans from '@/components/TodaysCleans'
export const dynamic='force-dynamic'
export default async function Page({searchParams}:{searchParams:Promise<{date?:string}>}){
 const {date}=await searchParams
 const access=await getStaffAccess()
 if(!access)redirect('/login')
 return <StaffShell title="Today's Refreshes"><TodaysCleans mode="refreshes" initialDate={date&&/^\d{4}-\d{2}-\d{2}$/.test(date)?date:undefined}/></StaffShell>
}