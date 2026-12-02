import { redirect } from 'next/navigation'
import StaffShell from '@/components/StaffShell'
import StaffViewSwitcher from '@/components/StaffViewSwitcher'
import StaffAccessBoard from '@/components/StaffAccessBoard'
import StaffLoginActivity from '@/components/StaffLoginActivity'
import DailyStaffSchedule from '@/components/DailyStaffSchedule'
import { getStaffAccess, canEditDailyStaffing } from '@/lib/access'

export const dynamic='force-dynamic'

export default async function StaffPage(){
  const access=await getStaffAccess()
  if(!access) redirect('/login')
  if(!canEditDailyStaffing(access)) redirect('/dashboard')
  if(access.roleName!=='Owner'||access.isPreviewMode) return <StaffShell title="Staff"><DailyStaffSchedule/></StaffShell>
  return <StaffShell title="Staff"><StaffViewSwitcher staffing={<DailyStaffSchedule/>} access={<StaffAccessBoard/>} logins={<StaffLoginActivity/>}/></StaffShell>
}
