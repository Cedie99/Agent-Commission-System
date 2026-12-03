import { createFileRoute, redirect } from '@tanstack/react-router';

/** The page's earlier address, so old links and bookmarks still open it. */
export const Route = createFileRoute('/_app/price-list-items')({
  beforeLoad: () => {
    throw redirect({ to: '/price-lists', replace: true });
  },
});
