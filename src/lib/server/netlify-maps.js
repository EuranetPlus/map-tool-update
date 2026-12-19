import { env } from '$env/dynamic/private';

const CONFIG_PATH = 'netlify.toml';
const MARKER_PATH = '.map-tool-netlify';
const BUILD_COMMAND = "api_backup=$(mktemp -d) && trap 'if [ -d \"$api_backup/api\" ]; then mv \"$api_backup/api\" src/routes/api; fi; rmdir \"$api_backup\"' EXIT && mv src/routes/api \"$api_backup/api\" && npm run build";
const BUILD_CONFIG = "[build]\n  command = \"api_backup=$(mktemp -d) && trap 'if [ -d \\\"$api_backup/api\\\" ]; then mv \\\"$api_backup/api\\\" src/routes/api; fi; rmdir \\\"$api_backup\\\"' EXIT && mv src/routes/api \\\"$api_backup/api\\\" && npm run build\"\n  publish = \"build\"\n[build.environment]\n  NODE_VERSION = \"24\"\n";

const SVELTE_CONFIG = "import { createHash } from 'node:crypto';\nimport { readFile, writeFile } from 'node:fs/promises';\n\nexport default {\n\tkit: {\n\t\tadapter: {\n\t\t\tname: 'netlify-static-map',\n\t\t\tasync adapt(builder) {\n\t\t\t\tbuilder.rimraf('build');\n\t\t\t\tbuilder.writeClient('build');\n\t\t\t\tawait builder.generateFallback('build/index.html');\n\t\t\t\tconst html = await readFile('build/index.html', 'utf8');\n\t\t\t\tawait writeFile('build/index.html', html.replace('</head>', '<style>iframe#nl-badge-frame { display: none !important; }</style></head>'));\n\t\t\t\tconst hashes = [...html.matchAll(/<script(?:\\s[^>]*)?>([\\s\\S]*?)<\\/script>/gi)]\n\t\t\t\t\t.filter(([, source]) => source.trim())\n\t\t\t\t\t.map(([, source]) => \"'sha256-\" + createHash('sha256')\n\t\t\t\t\t\t.update(source.replace(/\\r\\n?/g, '\\n')).digest('base64') + \"'\");\n\t\t\t\tawait writeFile('build/_headers', \"/*\\n  Content-Security-Policy: script-src 'self' \" + hashes.join(' ') + \"\\n\");\n\t\t\t}\n\t\t}\n\t}\n};\n";

export function isVercelProjectLimit(response, error) {
	if (response.status < 400 || response.status >= 500) return false;
	const code = error?.code;
	const message = error?.message ?? '';
	if (
		/^The project [a-z0-9_-]+ could not be created because this team has reached the \d+ project Hobby limit\.?$/i.test(
			message
		)
	) {
		return true;
	}
	return (
		code === 'project_limit_reached' ||
		((code === 'forbidden' || code === 'bad_request') &&
			/^(?:you(?:r team)? (?:have|has) reached (?:the|your) (?:maximum number of projects|project limit|limit of \d+ projects)|(?:the )?(?:maximum number of projects|project limit) (?:has been )?reached)(?:[.!]|$)/i.test(
				error?.message ?? ''
			))
	);
}

async function netlify(path, operation, body) {
	const token = env.NETLIFY_AUTH_TOKEN?.trim();
	const team = env.NETLIFY_ACCOUNT_SLUG?.trim();
	if (!token || !team) throw new Error('Netlify deployment is not configured');

	const response = await fetch(`https://api.netlify.com/api/v1/${path}`, {
		method: body ? 'POST' : 'GET',
		headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
		body: body ? JSON.stringify(body) : undefined
	});
	if (!response.ok) {
		throw new Error(`Netlify API failed to ${operation} (HTTP ${response.status})`);
	}
	return response.json();
}

// Search within the configured team. A successful empty list means no project exists.
async function findNetlifySite(name) {
	const team = env.NETLIFY_ACCOUNT_SLUG?.trim();
	if (!team) throw new Error('Netlify deployment is not configured');
	const query = new URLSearchParams({ name, per_page: '100' });
	const sites = await netlify(`${encodeURIComponent(team)}/sites?${query}`, 'list team projects');
	if (!Array.isArray(sites)) throw new Error('Netlify returned an invalid project list');
	return sites.find((site) => site.name?.toLowerCase() === name);
}

function githubRepositoryPath(value) {
	if (typeof value !== 'string') return '';
	return value
		.replace(/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)/i, '')
		.replace(/\.git$/i, '')
		.toLowerCase();
}

function siteResult(site, owner, repo) {
	if (site.account_slug?.toLowerCase() !== env.NETLIFY_ACCOUNT_SLUG?.trim().toLowerCase()) {
		throw new Error('Netlify project is in an unexpected team');
	}

	const expectedRepo = `${owner}/${repo}`.toLowerCase();
	const linkedRepository = site.build_settings ?? site.repo;
	const repoPath = linkedRepository?.repo_path || site.repo?.repo_path ||
		linkedRepository?.repo_url || site.repo?.repo_url;
	if (githubRepositoryPath(repoPath) !== expectedRepo) {
		throw new Error('Netlify project is not linked to the expected GitHub repository');
	}
	const branch = linkedRepository.repo_branch || site.repo?.repo_branch;
	if (branch !== 'main' && branch !== 'refs/heads/main') {
		throw new Error('Netlify project does not deploy from the main branch');
	}

	const url = new URL(site.ssl_url || site.url);
	if (!['http:', 'https:'].includes(url.protocol) || !url.hostname.endsWith('.netlify.app')) {
		throw new Error('Netlify did not return a valid HTTPS project URL');
	}
	url.protocol = 'https:';
	url.searchParams.set('view', 'fullscreen');
	return { provider: 'netlify', projectUrl: url.href, dashboardUrl: site.admin_url };
}

export async function isNetlifyMap(octokit, owner, repo) {
	try {
		await octokit.repos.getContent({ owner, repo, path: MARKER_PATH, ref: 'main' });
		return true;
	} catch (error) {
		if (error.status === 404) return false;
		throw error;
	}
}

export async function getNetlifyMap(octokit, owner, repo) {
	if (!(await isNetlifyMap(octokit, owner, repo))) return null;
	const site = await findNetlifySite(repo.toLowerCase());
	if (!site) throw new Error('The Netlify project for this map has not been created yet');
	return siteResult(site, owner, repo);
}

export async function deployNetlifyMap(octokit, repository) {
	const installationId = Number(env.NETLIFY_GITHUB_INSTALLATION_ID);
	const team = env.NETLIFY_ACCOUNT_SLUG?.trim();
	if (
		!env.NETLIFY_AUTH_TOKEN ||
		!team ||
		!Number.isSafeInteger(installationId) ||
		installationId < 1
	) {
		throw new Error('Netlify deployment is not configured. Check the token, team and installation ID.');
	}
	const {
		name: repo,
		owner: { login: owner }
	} = repository;
	const name = repo.toLowerCase();
	if (!/^map-[a-z0-9-]+$/.test(name)) {
		throw new Error('Netlify requires a map- repository name with letters, numbers and hyphens');
	}
	const existing = await findNetlifySite(name);
	if (existing) return siteResult(existing, owner, repo);

	const scope = { owner, repo };
	const { data: ref } = await octokit.git.getRef({ ...scope, ref: 'heads/main' });
	const { data: base } = await octokit.git.getCommit({ ...scope, commit_sha: ref.object.sha });
	const { data: tree } = await octokit.git.createTree({
		...scope,
		base_tree: base.tree.sha,
		tree: Object.entries({
			[MARKER_PATH]: 'netlify\n',
			[CONFIG_PATH]: BUILD_CONFIG,
			'svelte.config.js': SVELTE_CONFIG,
			'src/routes/+page.js': 'export const ssr = false;\n'
		}).map(([path, content]) => ({ path, content, mode: '100644', type: 'blob' }))
	});
	if (tree.sha !== base.tree.sha) {
		const { data: commit } = await octokit.git.createCommit({
			...scope,
			tree: tree.sha,
			parents: [base.sha],
			message: 'Prepare static map for Netlify'
		});
		await octokit.git.updateRef({ ...scope, ref: 'heads/main', sha: commit.sha });
	}
	const site = await netlify(`${encodeURIComponent(team)}/sites`, 'create the project from GitHub', {
		name,
		repo: {
			provider: 'github',
			repo: repository.full_name,
			repo_id: repository.id,
			installation_id: installationId,
			branch: 'main',
			private: repository.private,
			cmd: BUILD_COMMAND,
			dir: 'build'
		}
	});
	return siteResult(site, owner, repo);
}
