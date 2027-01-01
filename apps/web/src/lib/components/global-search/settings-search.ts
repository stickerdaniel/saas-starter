import { ORGANIZATION_CONFIG } from '@repo/product-config/src/config/organizations.ts';

const SETTINGS_TABS = ['account', 'password', 'email', 'security', 'apps', 'organization'] as const;
export type SettingsTab = (typeof SETTINGS_TABS)[number];
export type SettingsSearchId = SettingsTab | 'billing';

export function settingsTabs(): SettingsTab[] {
	return SETTINGS_TABS.filter((tab) => tab !== 'organization' || ORGANIZATION_CONFIG.collaboration);
}

const SEARCH_WORDS: Record<SettingsSearchId, string> = {
	account: `account profile name photo picture avatar privacy analytics
		konto profil foto bild datenschutz nutzungsanalysen
		cuenta perfil nombre imagen privacidad analítica
		compte nom image confidentialité`,
	password: `password change set
		passwort ändern einrichten kennwort
		contraseña cambiar establecer
		mot de passe changer définir`,
	email: `email e-mail mail address change
		adresse ändern
		correo electrónico dirección cambiar
		changer`,
	security: `security passkeys fingerprint biometrics
		sicherheit fingerabdruck biometrie
		seguridad huella biometría
		sécurité empreinte biométrie`,
	apps: `apps connected connections access revoke mcp
		verbundene verbindungen zugriff widerrufen
		conectadas conexiones acceso revocar
		connectées connexions accès révoquer`,
	organization: `organization team members invite roles
		organisation mitglieder einladen rollen
		organización equipo miembros invitar
		équipe membres inviter rôles`,
	billing: `billing invoices payment card receipts subscription cancel plan
		abrechnung rechnungen zahlung karte belege abonnement kündigen tarif
		facturación facturas pago tarjeta recibos suscripción cancelar
		facturation factures paiement carte reçus abonnement résilier`
};

function words(text: string): string[] {
	return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').split(/\s+/).filter(Boolean);
}

export function matchesSettings(id: SettingsSearchId, label: string, query: string): boolean {
	const known = words(`${label} ${SEARCH_WORDS[id]}`);
	return words(query).every((term) => known.some((word) => word.startsWith(term)));
}
