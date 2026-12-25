import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useAuth } from '@/stores';
import { errorMessage } from '@/lib/api';
import { Button } from '@/components/ui';
import { AuthLayout, Field, inputCls } from './AuthLayout';

const schema = z.object({ email: z.string().email('Enter a valid email'), password: z.string().min(1, 'Password is required') });
type Form = z.infer<typeof schema>;

export default function LoginPage() {
  const login = useAuth((s) => s.login);
  const nav = useNavigate();
  const [params] = useSearchParams();
  const [error, setError] = useState<string | null>(params.get('expired') ? 'Your session expired. Please sign in again.' : null);
  const { register, handleSubmit, formState } = useForm<Form>({ resolver: zodResolver(schema) });
  const onSubmit = async (v: Form) => {
    setError(null);
    try {
      const user = await login(v.email, v.password);
      const next = params.get('next');
      nav(next && next.startsWith('/') && !next.startsWith('//') ? next : user.role === 'ADMIN' ? '/admin/overview' : '/app/overview', { replace: true });
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <AuthLayout
      title="Sign in"
      footer={
        <p className="text-center font-body-sm text-body-sm text-on-surface-variant">
          No account?{' '}
          <Link to="/register" className="font-semibold text-primary hover:underline">
            Create one
          </Link>
        </p>
      }
    >
      <form className="space-y-space-lg" onSubmit={handleSubmit(onSubmit)} noValidate>
        {error && (
          <div role="alert" className="rounded-lg bg-error-container px-space-md py-space-sm font-body-sm text-body-sm text-on-error-container">
            {error}
          </div>
        )}
        <Field label="Email" htmlFor="email" error={formState.errors.email?.message}>
          <input id="email" type="email" autoComplete="email" className={inputCls} {...register('email')} />
        </Field>
        <Field label="Password" htmlFor="password" error={formState.errors.password?.message}>
          <input id="password" type="password" autoComplete="current-password" className={inputCls} {...register('password')} />
        </Field>
        <Button type="submit" className="w-full" loading={formState.isSubmitting} icon="login">
          Sign in
        </Button>
      </form>
    </AuthLayout>
  );
}
