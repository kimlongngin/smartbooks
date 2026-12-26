import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useAuth } from '@/stores';
import { errorMessage } from '@/lib/api';
import { Button } from '@/components/ui';
import { AuthLayout, Field, inputCls } from './AuthLayout';

const schema = z
  .object({
    name: z.string().min(2, 'Name must be at least 2 characters').max(120),
    email: z.string().email('Enter a valid email'),
    password: z.string().min(10, 'At least 10 characters').regex(/[A-Za-z]/, 'Must contain a letter').regex(/[0-9]/, 'Must contain a digit'),
    confirm: z.string(),
    privacy: z.literal(true, { errorMap: () => ({ message: 'Please agree to the privacy notice · សូមយល់ព្រមលើសេចក្តីជូនដំណឹងអំពីឯកជនភាព' }) }),
  })
  .refine((v) => v.password === v.confirm, { path: ['confirm'], message: 'Passwords do not match' });
type Form = z.infer<typeof schema>;

export default function RegisterPage() {
  const registerUser = useAuth((s) => s.register);
  const nav = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const { register, handleSubmit, formState } = useForm<Form>({ resolver: zodResolver(schema) });
  const onSubmit = async (v: Form) => {
    setError(null);
    try {
      await registerUser(v.name, v.email, v.password, { privacyAccepted: v.privacy });
      nav('/app/overview', { replace: true });
    } catch (e) {
      setError(errorMessage(e));
    }
  };
  return (
    <AuthLayout
      title="Create your account"
      subtitle="Business users can upload spreadsheets and build dashboards without SQL."
      footer={
        <p className="text-center font-body-sm text-body-sm text-on-surface-variant">
          Already registered?{' '}
          <Link to="/login" className="font-semibold text-primary hover:underline">
            Sign in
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
        <Field label="Full name" htmlFor="name" error={formState.errors.name?.message}>
          <input id="name" autoComplete="name" className={inputCls} {...register('name')} />
        </Field>
        <Field label="Email" htmlFor="email" error={formState.errors.email?.message}>
          <input id="email" type="email" autoComplete="email" className={inputCls} {...register('email')} />
        </Field>
        <Field label="Password" htmlFor="password" error={formState.errors.password?.message}>
          <input id="password" type="password" autoComplete="new-password" className={inputCls} {...register('password')} />
        </Field>
        <Field label="Confirm password" htmlFor="confirm" error={formState.errors.confirm?.message}>
          <input id="confirm" type="password" autoComplete="new-password" className={inputCls} {...register('confirm')} />
        </Field>
        <div>
          <label htmlFor="privacy" className="flex items-start gap-2 font-body-sm text-body-sm text-on-surface-variant">
            <input id="privacy" type="checkbox" className="mt-1 h-4 w-4 accent-primary" {...register('privacy')} />
            <span>
              I agree to the{' '}
              <Link to="/privacy" target="_blank" className="font-semibold text-primary hover:underline">
                privacy notice
              </Link>{' '}
              · ខ្ញុំយល់ព្រមលើ{' '}
              <Link to="/privacy" target="_blank" className="font-khmer font-semibold text-primary hover:underline">
                សេចក្តីជូនដំណឹងអំពីឯកជនភាព
              </Link>
            </span>
          </label>
          {formState.errors.privacy?.message && <p className="mt-1 font-body-sm text-body-sm text-error">{formState.errors.privacy.message}</p>}
        </div>
        <Button type="submit" className="w-full" loading={formState.isSubmitting} icon="person_add">
          Create account
        </Button>
      </form>
    </AuthLayout>
  );
}
