import type { Access } from "../src/domain/permissions.ts";

/**
 * The Grok Bot mark, one pose per level: shaking its head under a ban sign, blinking, or
 * looking over a laptop it sits behind. Drawn inline rather than loaded, so the CSS can colour
 * and move its parts. Decorative, because the level's label sits right beside it.
 */
export function PermIcon({ level }: { level: Access }) {
	return (
		<svg class={`perm-icon perm-${level}`} viewBox="0 0 48 48" width={32} height={32} aria-hidden="true">
			<g class="perm-head">
				<circle class="perm-body" cx={24} cy={24} r={19} />
				<g class="perm-eyes">
					<path class="perm-eye" d="M23.6 15 28.1 20.9" stroke-width={4.8} />
					<path class="perm-eye" d="M32.4 10.6 37.2 17" stroke-width={3.4} />
				</g>
			</g>
			{level === "readwrite" && (
				<g class="perm-laptop">
					<rect x={13} y={27} width={22} height={13.5} rx={2} />
					<rect x={10} y={40.5} width={28} height={2.5} rx={1.25} />
				</g>
			)}
			{level === "none" && (
				<>
					<g class="perm-ban-halo">
						<circle cx={24} cy={24} r={20} />
						<path d="M9.9 9.9 38.1 38.1" />
					</g>
					<g class="perm-ban">
						<circle cx={24} cy={24} r={20} />
						<path d="M9.9 9.9 38.1 38.1" />
					</g>
				</>
			)}
		</svg>
	);
}
