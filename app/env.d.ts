interface ImportMetaEnv {
	readonly VITE_LIFF_ID?: string;
}

type Liff = {
	init(config: { liffId: string }): Promise<void>;
	isLoggedIn(): boolean;
	login(config?: { redirectUri?: string }): void;
	getIDToken(): string | null;
	getProfile(): Promise<{ displayName?: string }>;
};

interface Window {
	liff?: Liff;
}
