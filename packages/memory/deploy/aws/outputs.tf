output "bucket_name" {
  value = aws_s3_bucket.memory.id
}

output "bucket_arn" {
  value = aws_s3_bucket.memory.arn
}

output "team_url" {
  description = "Value of MEMORY_TEAM_URL."
  value       = "s3://${aws_s3_bucket.memory.id}"
}

output "region" {
  description = "Value of MEMORY_AWS_REGION."
  value       = local.region
}

output "kms_key_arn" {
  value = aws_kms_key.memory.arn
}

output "reviewer_function_name" {
  value = aws_lambda_function.reviewer.function_name
}

output "reviewer_role_arn" {
  value = aws_iam_role.reviewer.arn
}

output "log_group_name" {
  value = aws_cloudwatch_log_group.reviewer.name
}

output "failure_queue_url" {
  description = "Queue that receives the requests the reviewer could not finish."
  value       = aws_sqs_queue.failures.url
}

output "failure_queue_arn" {
  value = aws_sqs_queue.failures.arn
}
