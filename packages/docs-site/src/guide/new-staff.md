# Getting started with your workspace

Use the address and account provided by your organization. Select **English** on the sign-in page or under **Personal settings → Appearance**. If the organization selector is available, choose the organization that owns the work. Switching organizations changes the records and resources you can see.

## Submit your first job

1. Open the jobs page and create a job. Give it a recognizable name. For a small command-line check on a Linux queue, select command mode and enter `echo hello`.
2. Choose a queue or automatic placement. Check requested resources before submitting. If an execution account is required, request one from personal settings and wait for the center to approve it.
3. Copy the platform job ID. In job details, check the status, exit code and log. Download the displayed log if you need to share a diagnostic excerpt.
4. For data inputs, confirm the dataset version and access before submitting. A move can change the cloud path while preserving the working filename. Replacing a file can invalidate the previous selection.

## Choose the right approver

| Request                                        | Who can help                          |
| ---------------------------------------------- | ------------------------------------- |
| Execution account or queue                     | Compute center administrator          |
| More cloud storage                             | Platform administrator                |
| Permission to use a provider dataset           | Data provider                         |
| Permission to use your own restricted material | Platform administrator                |
| Missing software revision or execution image   | Software publisher and compute center |

## Work in a support role

- **Center staff** can review requests, check queue assignments and reconcile raw usage by platform job ID. An expired approval requires a new request.
- **Platform administrators** can review the data queues under governance. Verify the applicant and asset before deciding. A withdrawn request cannot be approved.
- **Publishers** should check the software version, license policy, data requirements and executable runtime before release. Retain the version ID when reporting a workflow problem.
- **Operators** can inspect activity and distinguish the person who submitted a job from the person who canceled it. Authorization to read a record does not grant permission to change it.

## Troubleshooting and support

After a connection failure, reopen the original list and check the current status before submitting a second request. If the session expired, sign in again and verify the selected organization. If a job was canceled while finishing, confirm the scheduler result with your center.

Look for the support contact in the sidebar. If no contact is configured, use the help desk that issued your account. Include the time, organization, job or request ID, actions taken and a redacted error message. Keep private keys, passwords and restricted data out of the report.

The detailed [role guide](./role-map.md) and [user manual](../roles/user.md) are in Chinese.
