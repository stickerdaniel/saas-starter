let current = $state<string | null | undefined>(undefined);

export const supportUserId = {
	get current() {
		return current;
	},
	set current(next) {
		current = next;
	}
};

export function clearSupportUserId(): void {
	current = null;
}
