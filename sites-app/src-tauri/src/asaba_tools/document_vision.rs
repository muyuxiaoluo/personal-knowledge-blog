use super::{
    checked, decode,
    document_extract::{extract_document_image, ExtractedImage},
    folder_explore::resolve_authorized_file,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct InspectInput {
    path: String,
    question: String,
    project_id: Option<String>,
    folder: Option<String>,
    image_index: Option<usize>,
    page: Option<usize>,
}

pub(super) struct ImageRequest {
    path: String,
    question: String,
    image: ExtractedImage,
}

pub(super) fn prepare(
    bindings: &HashMap<String, Vec<String>>,
    workspace: &[String],
    value: Value,
) -> Result<ImageRequest, String> {
    let args: InspectInput = decode(value)?;
    let question = checked(args.question, 300)?;
    let (file, path) = resolve_authorized_file(
        bindings,
        workspace,
        args.project_id.as_deref(),
        args.folder.as_deref(),
        &args.path,
    )?;
    let image = extract_document_image(&file, args.image_index, args.page)?;
    Ok(ImageRequest {
        path,
        question,
        image,
    })
}

pub(super) async fn inspect(
    client: &reqwest::Client,
    key: &str,
    request: ImageRequest,
) -> Result<Value, String> {
    let ImageRequest {
        path,
        question,
        image,
    } = request;
    let data_url = format!(
        "data:{};base64,{}",
        image.mime,
        STANDARD.encode(&image.bytes)
    );
    let response = client.post("https://api.deepseek.com/chat/completions")
        .bearer_auth(key)
        .json(&json!({
            "model":"deepseek-flash",
            "thinking":{"type":"disabled"},
            "messages":[
                {"role":"system","content":"你是严谨的文档图表与扫描页阅读助手。请根据用户问题，准确提取图片中的文字、表格数据、公式、坐标轴刻度、曲线趋势或结构框图关系；看不清的内容明确说明未看清，严禁编造数字。"},
                {"role":"user","content":[
                    {"type":"text","text":question},
                    {"type":"image_url","image_url":{"url":data_url,"detail":"high"}}
                ]}
            ],
            "max_tokens":1200
        }))
        .send()
        .await
        .map_err(|_| "无法连接 DeepSeek 视觉服务。")?;
    if !response.status().is_success() {
        return Err(format!(
            "DeepSeek 视觉请求失败（HTTP {}）。",
            response.status().as_u16()
        ));
    }
    let body: Value = response
        .json()
        .await
        .map_err(|_| "无法读取 DeepSeek 视觉响应。")?;
    let analysis = body
        .pointer("/choices/0/message/content")
        .and_then(Value::as_str)
        .filter(|content| !content.trim().is_empty())
        .ok_or("DeepSeek 未返回图片解读。")?;
    Ok(json!({"path":path,"target":image.target,"analysis":analysis}))
}
