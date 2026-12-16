import { redirect, type LoaderFunctionArgs } from "react-router";

export function loader({ request }: LoaderFunctionArgs) {
  return redirect(`/ledger/withdrawals${new URL(request.url).search}`);
}
