terraform {
  required_version = ">= 1.6.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 5.0"
    }
  }
}

provider "aws" {
  region = var.aws_region

  default_tags {
    tags = {
      Project     = "intelliviaai-social-studio"
      Environment = var.environment
      ManagedBy   = "terraform"
    }
  }
}

resource "aws_cloudwatch_log_group" "api" {
  name              = "/ecs/intelliviaai-${var.environment}-api"
  retention_in_days = 30
}

resource "aws_cloudwatch_log_group" "worker" {
  name              = "/ecs/intelliviaai-${var.environment}-worker"
  retention_in_days = 30
}
