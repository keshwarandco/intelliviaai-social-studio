variable "aws_region" {
  type        = string
  description = "Primary AWS region for the dedicated IntelliviaAI cluster"
  default     = "eu-west-2"
}

variable "environment" {
  type    = string
  default = "production"
}

variable "vpc_id" {
  type        = string
  description = "Dedicated VPC ID (completely isolated from legacy shared hosts)"
}

variable "private_subnet_ids" {
  type        = list(string)
  description = "Private subnets for ECS API, Worker, and ElastiCache Redis"
}

variable "public_subnet_ids" {
  type        = list(string)
  description = "Public subnets for internet-facing ALB"
}

variable "acm_certificate_arn" {
  type        = string
  description = "ACM TLS certificate ARN covering api.intelliviaai.com"
}

variable "api_image" {
  type        = string
  description = "ECR image URI for @intellivia/api"
}

variable "worker_image" {
  type        = string
  description = "ECR image URI for @intellivia/worker"
}

variable "mongodb_uri" {
  type        = string
  sensitive   = true
  description = "Default MongoDB Atlas M10+ connection URI (keshwarandco org)"
}

variable "mongodb_uri_uk_eu" {
  type      = string
  sensitive = true
  default   = ""
}

variable "mongodb_uri_us_ca" {
  type      = string
  sensitive = true
  default   = ""
}

variable "mongodb_uri_ap_au" {
  type      = string
  sensitive = true
  default   = ""
}

variable "mongodb_uri_in" {
  type      = string
  sensitive = true
  default   = ""
}

variable "worker_desired_count" {
  type    = number
  default = 2
}

variable "worker_concurrency" {
  type    = number
  default = 8
}
