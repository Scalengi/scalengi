//! Process-authorized discussion API; no document mutations or transport dependencies.
pub(crate) use super::analyses::{
    delete as delete_analysis, list as analyses, read as analysis, save as save_analysis,
};
pub(crate) use super::commands::{create, delete_message, reply, treat, vote};
pub(crate) use super::reads::{detail, page, report, summary};
