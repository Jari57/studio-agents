import { useEffect, useState } from 'react';
import { Activity, ArrowLeft, RefreshCw, Users, Video } from 'lucide-react';
import { BACKEND_URL } from '../../constants';
import './OwnerControlCenter.css';

const REPORT_UNAVAILABLE = 'Studio reporting is temporarily unavailable.';
const responseErrors = {
  401: 'Sign in again to open the Owner Center.',
  403: 'The Owner Center requires StudioAgentsAI admin access.',
};

const jobLabels = [
  ['completed', 'Completed'],
  ['needs_attention', 'Needs attention'],
  ['running', 'Marked running'],
  ['queued', 'Queued'],
  ['cancelled', 'Cancelled'],
  ['other', 'Other state'],
];

export default function OwnerControlCenter({ user, onBack, onSignIn, onAnalytics }) {
  const [report, setReport] = useState(null);
  const [loading, setLoading] = useState(Boolean(user));
  const [error, setError] = useState('');
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    if (!user) return;
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      setError('');
      try {
        const request = async (forceRefresh) => {
          const token = await user.getIdToken(forceRefresh);
          return fetch(`${BACKEND_URL}/api/admin/owner-overview`, {
            headers: { Authorization: `Bearer ${token}` },
            cache: 'no-store',
            signal: controller.signal,
          });
        };
        let response = await request(false);
        if (response.status === 401) response = await request(true);
        if (!response.ok) {
          if (!controller.signal.aborted) {
            setReport(null);
            setError(responseErrors[response.status] || REPORT_UNAVAILABLE);
          }
          return;
        }
        const result = await response.json();
        if (!controller.signal.aborted) setReport(result);
      } catch {
        if (!controller.signal.aborted) {
          setReport(null);
          setError(REPORT_UNAVAILABLE);
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [user, refresh]);

  const jobs = report?.productionJobs;
  return (
    <section className="owner-center" aria-labelledby="owner-center-title">
      <button type="button" className="owner-center__button owner-center__back" onClick={onBack}>
        <ArrowLeft size={16} aria-hidden="true" /> Back to Studio
      </button>
      <header className="owner-center__header">
        <div>
          <p className="owner-center__caption">StudioAgentsAI</p>
          <h1 id="owner-center-title">Owner Control Center</h1>
          <p>Account and production job reporting.</p>
        </div>
        {user && (
          <button type="button" className="owner-center__button" disabled={loading} onClick={() => setRefresh(value => value + 1)}>
            <RefreshCw size={16} aria-hidden="true" /> Refresh
          </button>
        )}
      </header>

      {!user && (
        <div className="owner-center__card">
          <p>Sign in with your StudioAgentsAI admin account.</p>
          <button type="button" className="owner-center__button" onClick={onSignIn}>Sign in</button>
        </div>
      )}
      {loading && <p className="owner-center__muted" role="status">Loading owner reporting…</p>}
      {error && <p className="owner-center__card" role="alert">{error}</p>}
      {report && (
        <>
          <div className="owner-center__grid">
            <div className="owner-center__side">
              <section className="owner-center__card" aria-labelledby="owner-accounts-title">
                <h2 id="owner-accounts-title"><Users size={19} aria-hidden="true" /> Accounts</h2>
                <dl className="owner-center__stats">
                  <div>
                    <dt>Saved account profiles</dt>
                    <dd>{report.accountProfiles?.toLocaleString() ?? 'Unavailable'}</dd>
                  </div>
                </dl>
              </section>
              <section className="owner-center__card" aria-labelledby="owner-video-title">
                <h2 id="owner-video-title"><Video size={19} aria-hidden="true" /> Video operations</h2>
                <dl className="owner-center__stats">
                  <div>
                    <dt>Marked processing</dt>
                    <dd>{report.videoOperations?.toLocaleString() ?? 'Unavailable'}</dd>
                  </div>
                </dl>
              </section>
            </div>
            <section className="owner-center__card" aria-labelledby="owner-jobs-title">
              <h2 id="owner-jobs-title"><Activity size={19} aria-hidden="true" /> Orchestrator jobs</h2>
              {jobs === null ? <p>Job records are unavailable.</p> : jobs && (
                <>
                  <p className="owner-center__muted">
                    {jobs.limited ? `Status counts cover ${jobs.observed.toLocaleString()} saved jobs. More jobs exist.`
                      : `Status counts cover ${jobs.observed.toLocaleString()} saved jobs.`}
                  </p>
                  <dl className="owner-center__stats">
                    {jobLabels.filter(([key]) => key !== 'other' || jobs.statuses.other > 0).map(([key, label]) => (
                      <div key={key} className={key === 'needs_attention' && jobs.statuses[key] > 0 ? 'owner-center__attention' : undefined}>
                        <dt>{label}</dt>
                        <dd>{jobs.statuses[key].toLocaleString()}</dd>
                      </div>
                    ))}
                  </dl>
                </>
              )}
            </section>
          </div>
          <div className="owner-center__header">
            <p className="owner-center__muted">Updated <time dateTime={report.asOf}>{new Date(report.asOf).toLocaleString()}</time></p>
            {onAnalytics && <button type="button" className="owner-center__button" onClick={onAnalytics}>Open Admin Analytics</button>}
          </div>
        </>
      )}
    </section>
  );
}
