import { createContext, useCallback, useContext, useEffect, useMemo, useReducer, type ReactNode } from 'react';
import { api, setUnauthorizedHandler, tokenStore } from '../lib/api';
import type { Role, User } from '../lib/types';

interface AuthState {
  user: User | null;
  status: 'checking' | 'signedIn' | 'signedOut';
}

type AuthAction = { type: 'signedIn'; user: User } | { type: 'signedOut' };

function authReducer(_state: AuthState, action: AuthAction): AuthState {
  switch (action.type) {
    case 'signedIn':
      return { user: action.user, status: 'signedIn' };
    case 'signedOut':
      return { user: null, status: 'signedOut' };
  }
}

interface AuthValue extends AuthState {
  login: (email: string, password: string) => Promise<void>;
  register: (name: string, email: string, password: string) => Promise<void>;
  logout: () => void;
  hasRole: (...roles: Role[]) => boolean;
}

const AuthContext = createContext<AuthValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [state, dispatch] = useReducer(authReducer, {
    user: null,
    status: tokenStore.get() ? 'checking' : 'signedOut',
  });

  const logout = useCallback(() => {
    tokenStore.clear();
    dispatch({ type: 'signedOut' });
  }, []);

  // On page load, ask the server who the saved token belongs to.
  useEffect(() => {
    setUnauthorizedHandler(logout);
    if (!tokenStore.get()) return;
    api<User>('/auth/me')
      .then((user) => dispatch({ type: 'signedIn', user }))
      .catch(logout);
  }, [logout]);

  const value = useMemo<AuthValue>(() => {
    const signIn = (res: { accessToken: string; user: User }) => {
      tokenStore.set(res.accessToken);
      dispatch({ type: 'signedIn', user: res.user });
    };
    return {
      ...state,
      logout,
      login: async (email, password) =>
        signIn(await api('/auth/login', { method: 'POST', body: { email, password } })),
      register: async (name, email, password) =>
        signIn(await api('/auth/register', { method: 'POST', body: { name, email, password } })),
      hasRole: (...roles) => !!state.user && roles.includes(state.user.role),
    };
  }, [state, logout]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
