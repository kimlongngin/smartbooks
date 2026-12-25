import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Icon, PageLoader, StatusPill } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { fmtDateTime } from '@/lib/format';
import { toast, useAuth, useCompany } from '@/stores';

interface InvitePreview {
  invitation: {
    id: string;
    email: string;
    role: string;
    expiresAt: string;
    status: 'VALID' | 'EXPIRED' | 'ACCEPTED' | 'REVOKED' | 'UNAVAILABLE';
    invitedBy: string;
    company: { id: string; name: string; industry: string | null; country: string | null };
  };
}

export default function AcceptInvitationPage() {
  const { token = '' } = useParams();
  const nav = useNavigate();
  const { status: authStatus, user } = useAuth();
  const loadCompanies = useCompany((s) => s.loadCompanies);
  const switchCompany = useCompany((s) => s.switchCompany);

  const q = useQuery({
    queryKey: ['invitation', token],
    queryFn: () => api<InvitePreview>(`/invitations/${token}`),
    enabled: Boolean(token),
    retry: false,
  });

  const accept = useMutation({
    mutationFn: () => api<{ companyId: string; companyName: string; role: string }>(`/invitations/${token}/accept`, { method: 'POST' }),
    onSuccess: async (res) => {
      await loadCompanies(res.companyId);
      await switchCompany(res.companyId, false);
      toast.success(`Joined ${res.companyName} as ${res.role}`);
      nav(`/app/companies/${res.companyId}/overview`);
    },
    onError: (e) => toast.error(errorMessage(e)),
  });

  if (q.isLoading) return <PageLoader label="Loading invitation…" />;

  const inv = q.data?.invitation;
  const nextUrl = encodeURIComponent(`/invitations/${token}`);

  return (
    <div className="flex min-h-screen items-center justify-center bg-surface p-space-lg">
      <div className="w-full max-w-md rounded-2xl bg-surface-container-lowest p-space-xl shadow-tier2 ring-1 ring-outline-variant/30">
        <div className="flex items-center gap-space-sm">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary text-on-primary">
            <Icon name="hub" className="text-[22px]" />
          </span>
          <div>
            <div className="font-headline-sm text-headline-sm font-semibold text-on-surface">AutoBooks</div>
            <div className="font-label-sm text-label-sm text-outline">Company Workspace Invitation</div>
          </div>
        </div>

        {q.isError || !inv ? (
          <div className="mt-space-lg space-y-space-md">
            <h1 className="font-headline-md text-headline-md font-semibold text-error">Invitation not found</h1>
            <p className="font-body-sm text-body-sm text-on-surface-variant">
              This invitation link is invalid or no longer available. Ask a company administrator to send a new invitation.
            </p>
            <Link to="/app/overview" className="inline-flex items-center gap-1 font-label-md text-label-md font-semibold text-primary hover:underline">
              Return to AutoBooks
            </Link>
          </div>
        ) : (
          <div className="mt-space-lg space-y-space-lg">
            <div>
              <div className="flex items-center justify-between">
                <span className="font-label-sm text-label-sm uppercase tracking-wider text-outline">Invited to join</span>
                <StatusPill status={inv.status === 'VALID' ? 'READY' : 'FAILED'} label={inv.status} />
              </div>
              <h1 className="mt-1 font-headline-lg text-headline-lg font-bold text-on-surface">{inv.company.name}</h1>
              <p className="mt-1 font-body-sm text-body-sm text-on-surface-variant">
                {inv.invitedBy} invited <strong>{inv.email}</strong> as <strong>{inv.role}</strong>.
              </p>
              <p className="mt-1 font-code-mono text-label-sm text-outline">Expires {fmtDateTime(inv.expiresAt)}</p>
            </div>

            {inv.status !== 'VALID' ? (
              <div className="rounded-lg bg-error-container/40 p-space-md text-body-sm text-on-error-container">
                This invitation is <strong>{inv.status.toLowerCase()}</strong> and can no longer be accepted.
              </div>
            ) : authStatus === 'anonymous' ? (
              <div className="flex flex-col gap-space-sm">
                <Link
                  to={`/login?next=${nextUrl}`}
                  className="flex items-center justify-center gap-1.5 rounded-lg bg-primary px-space-lg py-2.5 font-label-md text-label-md font-semibold text-on-primary shadow-sm hover:bg-primary-container"
                >
                  Sign In to Accept
                </Link>
                <Link
                  to={`/register?next=${nextUrl}`}
                  className="flex items-center justify-center gap-1.5 rounded-lg bg-surface-container px-space-lg py-2.5 font-label-md text-label-md font-semibold text-on-surface hover:bg-surface-container-high"
                >
                  Create Account
                </Link>
              </div>
            ) : (
              <div className="space-y-space-sm">
                {user && user.email.toLowerCase() !== inv.email.toLowerCase() && (
                  <div className="rounded-lg bg-error-container/40 p-space-sm text-label-md text-on-error-container">
                    Signed in as <strong>{user.email}</strong>, but this invitation was sent to <strong>{inv.email}</strong>.
                  </div>
                )}
                <button
                  type="button"
                  disabled={accept.isPending}
                  onClick={() => accept.mutate()}
                  className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-primary px-space-lg py-2.5 font-label-md text-label-md font-semibold text-on-primary shadow-sm hover:bg-primary-container disabled:opacity-60"
                >
                  <Icon name="check_circle" className="text-[18px]" />
                  {accept.isPending ? 'Joining Workspace…' : `Accept & Join ${inv.company.name}`}
                </button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
