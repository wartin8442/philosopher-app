import Link from "next/link";
import { ACTION, StatusScreen } from "@/components/StatusScreen";

/** Any address that leads nowhere, including a philosopher held off the roster. */
export default function NotFound() {
  return (
    <StatusScreen
      title="There is nobody here"
      body="The page you asked for does not exist, or the philosopher you were looking for is not available."
    >
      <Link href="/explore" className={ACTION}>
        See who is available
      </Link>
      <Link href="/" className={ACTION}>
        Home
      </Link>
    </StatusScreen>
  );
}
