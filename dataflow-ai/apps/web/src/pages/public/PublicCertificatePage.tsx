import { btnClass } from '@/pages/education/Btn';
import { useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { Icon, PageLoader } from '@/components/ui';
import { api } from '@/lib/api';

interface CertData {
  valid: boolean;
  certificateNo: string;
  issuedAt: string;
  student: string;
  course: string;
  courseKm: string | null;
  className: string;
  startDate: string | null;
  endDate: string | null;
  school: { name: string; nameKm: string | null; logoUrl: string | null };
}

const day = (d: string | null) => (d ? new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }) : '');

/** Opened from the QR on a certificate: anyone (an employer, a school) can check it is real. */
export default function PublicCertificatePage() {
  const { token = '' } = useParams<{ token: string }>();
  const q = useQuery({ queryKey: ['public-cert', token], queryFn: () => api<CertData>(`/public/education/certificates/${token}`), retry: false });
  if (q.isLoading) return <PageLoader label="Checking certificate…" />;
  const d = q.data;
  return (
    <div className="flex min-h-screen items-center justify-center bg-[#f5f7fc] p-4">
      <div className="w-full max-w-md rounded-3xl bg-white p-6 text-center shadow-lg ring-1 ring-outline-variant/15">
        {!d ? (
          <>
            <Icon name="gpp_bad" className="text-[52px] text-error" />
            <h1 className="mt-2 text-xl font-black">Certificate not found</h1>
            <p className="mt-1 text-sm text-on-surface-variant">This QR code does not match any certificate. It may be fake or mistyped. វិញ្ញាបនបត្រនេះមិនត្រឹមត្រូវ</p>
          </>
        ) : (
          <>
            {d.school.logoUrl && <img src={d.school.logoUrl} alt="" className="mx-auto mb-2 h-14 w-14 object-contain" />}
            <div className="text-[11px] font-bold uppercase tracking-wider text-primary">{d.school.name}{d.school.nameKm ? ` · ${d.school.nameKm}` : ''}</div>
            <div className={`mx-auto mt-3 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-sm font-bold ${d.valid ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-800'}`}>
              <Icon name={d.valid ? 'verified' : 'warning'} className="text-[18px]" /> {d.valid ? 'Valid certificate · វិញ្ញាបនបត្រត្រឹមត្រូវ' : 'No longer valid'}
            </div>
            <h1 className="mt-4 text-2xl font-black">{d.student}</h1>
            <p className="text-sm text-on-surface-variant">completed</p>
            <p className="text-lg font-bold">{d.course}</p>
            {d.courseKm && <p className="text-sm text-on-surface-variant">{d.courseKm}</p>}
            <p className="mt-1 text-xs text-outline">{d.className}{d.startDate ? ` · ${day(d.startDate)}` : ''}{d.endDate ? ` → ${day(d.endDate)}` : ''}</p>
            <div className="mt-4 rounded-2xl bg-surface-container-low/60 p-3 text-xs">
              <div>Certificate No. <b className="font-code-mono">{d.certificateNo}</b></div>
              <div className="text-outline">Issued {day(d.issuedAt)}</div>
            </div>
            {d.valid && (
              <a href={`/api/v1/public/education/certificates/${token}/pdf`} target="_blank" rel="noopener noreferrer" className={btnClass({ tone: 'primary', size: 'lg', className: 'mt-4' })}>
                <Icon name="download" className="text-[18px]" /> Download certificate (PDF)
              </a>
            )}
          </>
        )}
      </div>
    </div>
  );
}
