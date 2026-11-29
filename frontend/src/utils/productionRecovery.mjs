// Account authorization belongs to the API. Within that account, a job may
// restore only into its linked project or the project created using that job's ID.
export function productionJobMatchesProject(job, projectId) {
  if (!job || typeof job !== 'object') return false;
  if (job.projectId) return job.projectId === projectId;
  return !projectId || job.id === projectId;
}
