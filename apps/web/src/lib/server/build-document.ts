export const [buildDocument]: readonly unknown[] = Object.values(
	import.meta.glob('/src/lib/server/_generated/e2e-config.json', {
		eager: true,
		query: '?raw',
		import: 'default'
	})
);
