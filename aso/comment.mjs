export async function updateComment({github,context,summary}){
  const pr=context.payload.pull_request;
  if(!pr||pr.head.repo?.full_name!==pr.base.repo.full_name||pr.user?.login==='dependabot[bot]')return 'summary only';
  const marker='<!-- asodock-release-review:v1 -->';
  const params={...context.repo,issue_number:pr.number};
  const api=github.rest.issues;
  const previous=(await github.paginate(api.listComments,{...params,per_page:100}))
    .find(c=>c.user?.login==='github-actions[bot]'&&c.body?.startsWith(marker));
  const body=marker+'\n'+summary;
  if(previous?.body===body)return 'unchanged';
  if(body.length>65000)return 'summary only';
  if(previous){
    await api.updateComment({...context.repo,comment_id:previous.id,body});
    return 'updated';
  }
  await api.createComment({...params,body});
  return 'created';
}
