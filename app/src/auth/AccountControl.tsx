import { LogIn, LogOut, UserRound } from "lucide-react";
import { useAccount } from "./AccountProvider";
import "./account.css";

export function AccountControl({ full = false }: { full?: boolean }) {
  const account = useAccount();
  const disabled = !account.configured || account.loading || account.offline;
  const explanation = account.offline
    ? "Connect to the internet to manage your account."
    : !account.configured
      ? "Auth0 sign-in is not configured on this deployment."
      : "";
  const label = account.loading
    ? "Connecting…"
    : account.authenticated
      ? "Sign out"
      : "Sign in";
  const action = (
    <button
      type="button"
      className="account-button"
      disabled={disabled}
      title={explanation || label}
      aria-label={
        account.authenticated ? `Sign out ${account.name}` : "Sign in to markr"
      }
      onClick={() =>
        void (account.authenticated ? account.signOut() : account.signIn())
      }
    >
      {account.authenticated ? <LogOut size={17} /> : <LogIn size={17} />}
      <span>{label}</span>
    </button>
  );
  return (
    <div
      className={`account-control${full ? " account-panel" : ""}`}
      data-account-configured={account.configured}
    >
      {full && (
        <>
          <h3>
            <UserRound size={17} />
            Your markr account
          </h3>
          {account.authenticated ? (
            <p>
              Signed in as <strong>{account.name}</strong>
              {account.email && <small>{account.email}</small>}
            </p>
          ) : (
            <p>
              Sign in securely with Auth0. Your notebook remains saved on this
              device.
            </p>
          )}
          {explanation && <p className="account-note">{explanation}</p>}
        </>
      )}
      {action}
      {account.error && (
        <span className="account-error" role="alert">
          {account.error}
        </span>
      )}
    </div>
  );
}
