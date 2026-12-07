use crate::modules::feedback::public as feedback;
use crate::{
    application::request::{Command, Operation},
    error::{Error, Result},
    infrastructure::database as db,
    modules::authorization::public as auth,
    protocol::Protocol,
};
use serde_json::Value;
pub(super) async fn execute(
    p: &Protocol,
    tx: &mut db::Tx,
    a: &auth::Actor,
    command: Command,
    session: &crate::context::Session,
) -> Result<Value> {
    let Command {
        operation,
        target,
        input: v,
        query: q,
    } = command;
    let input = |name: &str| p.input(name, v.clone());
    match operation {
        Operation::Feedbacks => feedback::page(tx, a, &q, p).await,
        Operation::CreateFeedback => {
            feedback::create(tx, a, session, &input("feedbackCreateInput")?).await
        }
        Operation::FeedbackDetail => feedback::detail(tx, a, target.id()?, &q, p).await,
        Operation::FeedbackSummary => feedback::summary(tx, a, target.id()?).await,
        Operation::ReplyFeedback => {
            feedback::reply(tx, a, session, target.id()?, &input("feedbackReplyInput")?).await
        }
        Operation::VoteFeedback => {
            feedback::vote(tx, a, target.id()?, &input("feedbackVoteInput")?).await
        }
        Operation::TreatFeedback => {
            feedback::treat(tx, a, target.id()?, &input("feedbackTreatInput")?).await
        }
        Operation::DeleteFeedbackMessage => {
            feedback::delete_message(tx, a, target.id()?, target.child()?).await
        }
        Operation::FeedbackReportPreview => {
            feedback::report(tx, a, &input("feedbackReportQueryInput")?, p).await
        }
        Operation::FeedbackReports => feedback::analyses(tx, a).await,
        Operation::FeedbackReport => feedback::analysis(tx, a, target.id()?).await,
        Operation::SaveFeedbackReport => {
            feedback::save_analysis(tx, a, target.id()?, &input("feedbackReportSaveInput")?, p)
                .await
        }
        Operation::DeleteFeedbackReport => {
            feedback::delete_analysis(tx, a, target.id()?, &input("inventoryDeleteInput")?).await
        }
        _ => Err(Error::new(404, "NOT_FOUND")),
    }
}
