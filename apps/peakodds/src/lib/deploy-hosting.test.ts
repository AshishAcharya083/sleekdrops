// The hosting side of the two PeakOdds deploys: each one creates the Pages
// project on its first run, with main as its production branch, so the only
// hand step left is setting the project name and site URL variables.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { envAssignment, readWorkflow } from './workflow-source.ts';

const READY = "if: steps.config.outputs.ready == 'true'";

function stepUsing(workflow: string, action: string): string {
  const step = workflow.split(/^\s*- name: /m).find((text) => text.includes(`uses: ./.github/actions/${action}\n`));
  assert.ok(step, `no step uses ./.github/actions/${action}`);
  return step;
}

for (const name of ['deploy-peakodds-develop.yml', 'deploy-peakodds.yml']) {
  test(`${name} makes main the project's production branch before it uploads, once configured`, () => {
    const workflow = readWorkflow(name);
    const zone = stepUsing(workflow, 'pages-account');
    const branch = stepUsing(workflow, 'pages-production-branch');
    assert.ok(workflow.indexOf(zone) < workflow.indexOf(branch));
    const upload = stepUsing(workflow, 'pages-deploy');
    assert.ok(branch.includes(READY), 'missing settings prevent a Pages change');
    assert.equal(envAssignment(branch, 'project-name'), '${{ vars.PUNTERGANG_PAGES_PROJECT }}');
    assert.equal(envAssignment(branch, 'production-branch'), 'main');
    assert.equal(envAssignment(branch, 'api-token'), '${{ secrets.CLOUDFLARE_API_TOKEN }}');
    assert.equal(envAssignment(branch, 'account-id'), '${{ steps.zone.outputs.account }}');
    assert.equal(envAssignment(upload, 'account-id'), '${{ steps.zone.outputs.account }}');
    assert.ok(workflow.indexOf(branch) < workflow.indexOf(upload), 'the project has to exist before the upload');
  });
}

for (const name of ['deploy-develop', 'deploy-production', 'deploy-peakodds-develop', 'deploy-peakodds']) {
  test(`${name} rebuilds on every merge and only deploys its own branch`, () => {
    const workflow = readWorkflow(name + '.yml');
    const branch = name.endsWith('develop') ? 'develop' : 'main';
    assert.ok(workflow.includes(`push:\n    branches: [${branch}]`));
    assert.doesNotMatch(workflow, /^\s*paths(?:-ignore)?:/m);
    assert.ok(workflow.includes(`if: github.ref == 'refs/heads/${branch}'`));
  });
}

test('only production binds domains, with the same project, origin and account as the build', () => {
  const workflow = readWorkflow('deploy-peakodds.yml');
  const domains = stepUsing(workflow, 'pages-domains');
  assert.ok(domains.includes(READY));
  assert.ok(workflow.indexOf(domains) > workflow.indexOf(stepUsing(workflow, 'pages-deploy')));
  assert.equal(envAssignment(domains, 'site-url'), '${{ vars.PEAKODDS_SITE_URL }}');
  assert.equal(envAssignment(domains, 'project-name'), '${{ vars.PUNTERGANG_PAGES_PROJECT }}');
  assert.equal(envAssignment(domains, 'account-id'), '${{ steps.zone.outputs.account }}');
  assert.equal(envAssignment(domains, 'api-token'), '${{ secrets.CLOUDFLARE_API_TOKEN }}');
  assert.doesNotMatch(readWorkflow('deploy-peakodds-develop.yml'), /actions\/pages-domains/);
});
