import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, errorMessage } from '@/lib/api';
import { useAuth, toast } from '@/stores';
import { Icon } from '@/components/ui';

export default function ActivateEmployeePage() {
  const { token = '' } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const bootstrap = useAuth((s) => s.bootstrap);
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError('Password must be at least 8 characters long.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Passwords do not match.');
      return;
    }
    setSubmitting(true);
    try {
      await api('/public/ess/activate', {
        method: 'POST',
        body: {
          token,
          password,
          ...(name.trim() ? { name: name.trim() } : {}),
        },
      });
      await bootstrap();
      toast.success('Your Employee Self-Service account is now active!');
      navigate('/app/ess', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-br from-slate-950 via-indigo-950 to-slate-900 px-4 py-12">
      <div className="w-full max-w-md rounded-3xl bg-white p-8 shadow-2xl ring-1 ring-white/10">
        <div className="mb-6 flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-600 text-white shadow-sm">
            <Icon name="badge" className="text-[22px]" />
          </span>
          <div>
            <h1 className="text-lg font-extrabold text-slate-900">Activate Employee Account</h1>
            <p className="text-xs text-slate-500">AutoBooks Employee Self-Service Portal</p>
          </div>
        </div>

        <div className="mb-5 rounded-2xl bg-indigo-50 p-3.5 text-xs text-indigo-900">
          Choose your own private password below. Your HR administrator never has access to your password, and your login stays linked exclusively to your authorized company records.
        </div>

        {error && (
          <div className="mb-4 rounded-xl bg-rose-50 px-3.5 py-2.5 text-xs font-semibold text-rose-700 ring-1 ring-rose-200">
            {error}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4 text-xs">
          <label className="block">
            <span className="font-semibold text-slate-700">Display Name (optional)</span>
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Leave blank to use your HR directory name"
              className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
            />
          </label>
          <label className="block">
            <span className="font-semibold text-slate-700">Private Password * (min. 8 characters)</span>
            <input
              type="password"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Create a strong password"
              className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
            />
          </label>
          <label className="block">
            <span className="font-semibold text-slate-700">Confirm Password *</span>
            <input
              type="password"
              required
              minLength={8}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="Re-enter your password"
              className="mt-1 w-full rounded-xl border border-slate-200 px-3.5 py-2.5 text-sm focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-100"
            />
          </label>
          <button
            type="submit"
            disabled={submitting || !token}
            className="mt-2 flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-3 text-sm font-bold text-white shadow-sm hover:bg-indigo-700 disabled:opacity-60"
          >
            <Icon name="verified_user" className="text-[18px]" />
            {submitting ? 'Activating Account…' : 'Activate & Open My Portal'}
          </button>
        </form>

        <div className="mt-6 text-center text-xs text-slate-500">
          Already activated?{' '}
          <Link to="/login" className="font-semibold text-indigo-600 hover:underline">
            Sign in to AutoBooks
          </Link>
        </div>
      </div>
    </div>
  );
}
