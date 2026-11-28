import { CompassIcon } from 'lucide-react';
import { Link, isRouteErrorResponse, useRouteError } from 'react-router';
import { EmptyState } from '@/components/common/states';
import { Button } from '@/components/ui/button';
import { useDocumentTitle } from '@/hooks/use-document-title';

export function NotFoundPage() {
  useDocumentTitle('Page not found');
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold tracking-tight">Page not found</h1>
      <EmptyState
        icon={CompassIcon}
        title="We couldn’t find that page"
        description="The link may be broken, or the page may have moved."
        action={
          <Button asChild>
            <Link to="/">Back to dashboard</Link>
          </Button>
        }
      />
    </div>
  );
}

/** Router error boundary for unexpected render or loader errors. */
export function RouteErrorPage() {
  const error = useRouteError();
  useDocumentTitle('Something went wrong');
  if (isRouteErrorResponse(error) && error.status === 404) return <NotFoundPage />;
  return (
    <div role="alert" className="mx-auto max-w-lg space-y-4 p-8 text-center">
      <h1 className="text-2xl font-semibold">Something went wrong</h1>
      <p className="text-muted-foreground">An unexpected error occurred. Reload the page to try again.</p>
      <Button onClick={() => window.location.reload()}>Reload</Button>
    </div>
  );
}

export { NotFoundPage as Component };
