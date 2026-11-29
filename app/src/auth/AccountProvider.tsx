import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { Auth0Provider, useAuth0 } from "@auth0/auth0-react";
import { isNetworkBlocked, useOffGrid } from "../notebook/offGrid";
import {
  ACCOUNT_RETURN_EVENT,
  readAuth0Configuration,
  safeReturnPath,
} from "./config";

interface Account {
  configured: boolean;
  loading: boolean;
  authenticated: boolean;
  offline: boolean;
  name: string;
  email?: string;
  error: string;
  signIn: () => Promise<void>;
  signOut: () => Promise<void>;
}
const noop = async () => {};
const DEFAULT: Account = {
  configured: false,
  loading: false,
  authenticated: false,
  offline: false,
  name: "",
  error: "",
  signIn: noop,
  signOut: noop,
};
const AccountContext = createContext<Account>(DEFAULT);
export const useAccount = () => useContext(AccountContext);

/** SDK lifetime is independent of the notebook; connectivity changes never remount App. */
function AccountController({
  publish,
}: {
  publish: (account: Account) => void;
}) {
  const { isLoading, isAuthenticated, user, error, loginWithRedirect, logout } =
    useAuth0();
  const [actionError, setActionError] = useState("");
  useEffect(() => {
    publish({
      configured: true,
      loading: isLoading,
      authenticated: isAuthenticated,
      offline: false,
      name: user?.name || user?.nickname || "Your account",
      email: user?.email,
      error:
        actionError ||
        (error ? "Sign-in could not finish. Please try again." : ""),
      signIn: async () => {
        if (isNetworkBlocked()) {
          setActionError("Connect to the internet to sign in.");
          return;
        }
        setActionError("");
        try {
          await loginWithRedirect({
            appState: {
              returnTo: location.pathname + location.search + location.hash,
            },
          });
        } catch {
          setActionError("Sign-in could not start. Please try again.");
        }
      },
      signOut: async () => {
        if (isNetworkBlocked()) {
          setActionError("Connect to the internet to sign out.");
          return;
        }
        setActionError("");
        try {
          await logout({ logoutParams: { returnTo: window.location.origin } });
        } catch {
          setActionError("Sign-out could not finish. Please try again.");
        }
      },
    });
  }, [
    isLoading,
    isAuthenticated,
    user,
    error,
    actionError,
    loginWithRedirect,
    logout,
    publish,
  ]);
  return null;
}

export function AccountProvider({ children }: { children: ReactNode }) {
  const [offGrid] = useOffGrid();
  const [online, setOnline] = useState(navigator.onLine);
  const [account, setAccount] = useState<Account>({
    ...DEFAULT,
    loading: true,
  });
  useEffect(() => {
    const sync = () => setOnline(navigator.onLine);
    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);
  const { config, error } = useMemo(() => {
    try {
      return { config: readAuth0Configuration(import.meta.env), error: "" };
    } catch {
      return {
        config: null,
        error: "Sign-in is not configured correctly on this deployment.",
      };
    }
  }, []);
  const offline = offGrid || !online;
  return (
    <AccountContext.Provider
      value={{
        ...account,
        configured: Boolean(config),
        offline,
        loading: !offline && Boolean(config) && account.loading,
        error: error || account.error,
      }}
    >
      {config && !offline && (
        <Auth0Provider
          domain={config.domain}
          clientId={config.clientId}
          authorizationParams={{
            redirect_uri: window.location.origin,
            scope: "openid profile email",
          }}
          cacheLocation="memory"
          useRefreshTokens={false}
          onRedirectCallback={(state) => {
            window.history.replaceState(
              {},
              document.title,
              safeReturnPath(state?.returnTo, window.location.origin),
            );
            window.dispatchEvent(new Event(ACCOUNT_RETURN_EVENT));
          }}
        >
          <AccountController publish={setAccount} />
        </Auth0Provider>
      )}
      {children}
    </AccountContext.Provider>
  );
}
