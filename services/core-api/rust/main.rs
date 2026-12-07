#[tokio::main]
async fn main() {
    scalengi_core_api::app::main(Vec::new(), &[]).await;
}
