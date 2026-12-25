import { Link } from 'react-router-dom';
import { useAuth } from '@/stores';
import { Icon } from '@/components/ui';

export default function UnauthorizedPage({ notFound }: { notFound?: boolean }) {
  const user = useAuth((s) => s.user);
  return (
    <div className="flex min-h-screen items-center justify-center bg-surface p-space-xl">
      <div className="max-w-md space-y-space-lg rounded-xl bg-surface-container-lowest p-space-xl text-center shadow-sm">
        <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-xl bg-error-container text-error">
          <Icon name={notFound ? 'search_off' : 'block'} className="text-[30px]" />
        </div>
        <h1 className="font-headline-lg text-headline-lg text-on-surface">{notFound ? 'Page not found' : 'Access denied'}</h1>
        <p className="font-body-md text-body-md text-on-surface-variant">
          {notFound ? 'The page you requested does not exist.' : 'Your account does not have permission to open this area. The admin console is available to administrators only.'}
        </p>
        <Link to={user ? (user.role === 'ADMIN' ? '/admin/overview' : '/app/overview') : '/login'} className="inline-flex items-center gap-1 rounded-lg bg-primary px-space-lg py-2 font-body-sm text-body-sm font-semibold text-on-primary hover:bg-primary-container">
          <Icon name="arrow_back" className="text-[18px]" /> {user ? 'Back to workspace' : 'Sign in'}
        </Link>
      </div>
    </div>
  );
}
